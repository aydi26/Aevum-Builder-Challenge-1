import {readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {config as loadDotenv} from "dotenv";
import {AEVUM_CHAIN_ID, AEVUM_DEPLOYMENTS, AEVUM_RPC_URL, resolveVaultAddress} from "@aevum/sdk";
import {getAddress, isAddress, isHex, type Address, type Hex} from "viem";

/**
 * Where the agent gets its addresses, its RPC and its keys — and what it does
 * when it gets nothing.
 *
 * ## The design constraint
 *
 * `pnpm agent:dry-run` has to work for a reviewer who has cloned the repo and
 * has no `.env`, no key, no tQDAY and no tUSD8. So every address resolves
 * through a chain that ends in a committed fact rather than in a crash:
 *
 *   CLI flag  →  environment  →  `contracts/deployments/<chainId>.json`  →  built-in
 *
 * The built-in values are the live Aevum testnet deployment. They are already
 * public — the vault is in `llms.txt` and `docs/DEPLOYMENTS.md`, and the actor
 * addresses are visible on the explorer against every seeded hold — so there is
 * nothing here a block explorer would not tell you. They are **addresses
 * only**; a key never has a default and is never read from anywhere but the
 * environment.
 *
 * ## Keys
 *
 * Read on demand, never at import time, so the read-only paths cannot fail on
 * a missing key. They are never printed, never logged, never put in an error
 * message and never written to `proof/`. {@link requireKey} returns the key and
 * nothing that holds it is ever formatted into output.
 */

/*//////////////////////////////////////////////////////////////
                              DOTENV
//////////////////////////////////////////////////////////////*/

/**
 * Load the nearest `.env` by walking up from the working directory.
 *
 * Plain `dotenv.config()` only looks at `./.env`, which breaks two normal
 * situations: running a script from a subdirectory, and running inside a git
 * worktree whose root is below the repository that holds the `.env`. Walking up
 * fixes both. Bounded to eight levels so a misconfigured cwd cannot send it
 * climbing to the filesystem root.
 *
 * `override: false` is deliberate: a variable already exported in the shell, or
 * injected by CI, wins over the file.
 */
export function loadEnvUpwards(from: string = process.cwd()): string | undefined {
  let dir = resolve(from);
  for (let i = 0; i < 8; i += 1) {
    const candidate = resolve(dir, ".env");
    const result = loadDotenv({path: candidate, override: false});
    if (result.error === undefined) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/*//////////////////////////////////////////////////////////////
                         DEPLOYED ADDRESSES
//////////////////////////////////////////////////////////////*/

/**
 * The live Aevum testnet vault, from the SDK rather than re-literalled here.
 *
 * `@aevum/sdk` owns this: it exports `PREAUTH_VAULT`, `AEVUM_DEPLOYMENTS` and
 * `resolveVaultAddress` precisely so that every consumer agrees about which
 * contract it is talking to. A second copy of the address in this file would be
 * a second thing to forget on a redeploy, which is the failure the SDK's
 * constant exists to prevent.
 */
export const FALLBACK_VAULT: Address = resolveVaultAddress() as Address;

/** Block the vault was deployed in — the floor for any log backfill. */
export const FALLBACK_DEPLOY_BLOCK = AEVUM_DEPLOYMENTS[AEVUM_CHAIN_ID].block;

/**
 * The seeded demo actors on Aevum testnet. Addresses only — public by
 * construction, since every seeded hold names them on the explorer.
 */
export const FALLBACK_ACTORS = {
  payer: "0xE7b7D74F2968697Da0545d298AD156A3e8867842" as Address,
  merchant: "0xd1E3Aa808bEf97d516f35e239f42a3be96648893" as Address,
  agent: "0x8FE3f80AD74BB952DfD808e79C6b8227a1b4e67A" as Address,
  sweeper: "0x3b8EFe3c178a86B056D5A74c5a117C1C9F477B86" as Address,
} as const;

type DeploymentFile = {
  chainId?: number;
  vault?: string;
  block?: number;
  deployer?: string;
};

/**
 * Read `contracts/deployments/<chainId>.json`, hunting upwards for the repo
 * root the same way {@link loadEnvUpwards} hunts for `.env`.
 *
 * Returns `undefined` rather than throwing: the file is a convenience, and a
 * missing one must not stop a read-only run.
 */
export function readDeploymentRegistry(
  chainId: number = AEVUM_CHAIN_ID,
  from: string = process.cwd(),
): {vault: Address; deployBlock: bigint} | undefined {
  let dir = resolve(from);
  for (let i = 0; i < 8; i += 1) {
    try {
      const raw = readFileSync(resolve(dir, "contracts", "deployments", `${chainId}.json`), "utf8");
      const parsed = JSON.parse(raw) as DeploymentFile;
      if (typeof parsed.vault === "string" && isAddress(parsed.vault)) {
        return {
          vault: getAddress(parsed.vault),
          deployBlock: typeof parsed.block === "number" ? BigInt(parsed.block) : FALLBACK_DEPLOY_BLOCK,
        };
      }
      return undefined;
    } catch {
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return undefined;
}

/*//////////////////////////////////////////////////////////////
                             RESOLUTION
//////////////////////////////////////////////////////////////*/

/** How a value was resolved. Printed next to it, so nothing looks invented. */
export type Provenance = "flag" | "env" | "deployments.json" | "built-in";

export type Resolved<T> = {value: T; via: Provenance; source: string};

function envAddress(names: readonly string[]): {value: Address; name: string} | undefined {
  for (const name of names) {
    const raw = process.env[name];
    if (raw !== undefined && raw.trim() !== "" && isAddress(raw.trim())) {
      return {value: getAddress(raw.trim()), name};
    }
  }
  return undefined;
}

/** Resolve an address through flag → env → built-in, reporting which won. */
export function resolveAddress(
  flag: string | undefined,
  envNames: readonly string[],
  fallback: Address,
  fallbackLabel: string,
): Resolved<Address> {
  if (flag !== undefined && flag.trim() !== "") {
    if (!isAddress(flag.trim())) throw new ConfigError(`"${flag}" is not a valid address.`);
    return {value: getAddress(flag.trim()), via: "flag", source: "command line"};
  }
  const fromEnv = envAddress(envNames);
  if (fromEnv) return {value: fromEnv.value, via: "env", source: fromEnv.name};
  return {value: fallback, via: "built-in", source: fallbackLabel};
}

/**
 * Resolve the vault through flag → env → deployments registry → the SDK's
 * constant, reporting which link in the chain won.
 *
 * The order is the SDK's documented precedence, with one addition: it checks
 * `contracts/deployments/44005.json` before falling back to the constant,
 * because that file is written by the deploy script from values it read back off
 * the chain and is therefore the authority if the two ever disagree.
 *
 * `resolveVaultAddress` from the SDK is the final link. It returns `undefined`
 * for a chain with no known deployment, which here means the operator pointed
 * the agent at a network nothing is deployed on — worth a sentence, not a
 * silent read against the zero address.
 */
export function resolveVault(flag: string | undefined): Resolved<Address> {
  if (flag !== undefined && flag.trim() !== "") {
    if (!isAddress(flag.trim())) throw new ConfigError(`"${flag}" is not a valid vault address.`);
    return {value: getAddress(flag.trim()), via: "flag", source: "command line"};
  }
  const fromEnv = envAddress(["FIDUCIA_VAULT", "PREAUTH_VAULT_ADDRESS", "NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS"]);
  if (fromEnv) return {value: fromEnv.value, via: "env", source: fromEnv.name};
  const registry = readDeploymentRegistry();
  if (registry) {
    return {value: registry.vault, via: "deployments.json", source: `contracts/deployments/${AEVUM_CHAIN_ID}.json`};
  }
  const known = resolveVaultAddress();
  if (known === undefined) {
    throw new ConfigError(
      `No vault is known for chain ${AEVUM_CHAIN_ID}. Set FIDUCIA_VAULT or pass --vault=0x…`,
    );
  }
  return {value: known, via: "built-in", source: "@aevum/sdk PREAUTH_VAULT"};
}

/** The RPC URL. Env wins; the SDK's constant is the default. */
export function resolveRpcUrl(flag?: string): Resolved<string> {
  if (flag !== undefined && flag.trim() !== "") return {value: flag.trim(), via: "flag", source: "command line"};
  const raw = process.env.AEVUM_RPC_URL;
  if (raw !== undefined && raw.trim() !== "") return {value: raw.trim(), via: "env", source: "AEVUM_RPC_URL"};
  return {value: AEVUM_RPC_URL, via: "built-in", source: "@aevum/sdk"};
}

/** First block worth scanning for logs. */
export function resolveDeployBlock(): bigint {
  const raw = process.env.FIDUCIA_DEPLOY_BLOCK;
  if (raw !== undefined && /^\d+$/.test(raw.trim())) return BigInt(raw.trim());
  return readDeploymentRegistry()?.deployBlock ?? FALLBACK_DEPLOY_BLOCK;
}

/*//////////////////////////////////////////////////////////////
                                KEYS
//////////////////////////////////////////////////////////////*/

/** Thrown for anything the operator can fix by editing `.env` or a flag. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Fetch a private key from the environment, or explain exactly what to set.
 *
 * The key is returned and nothing else: it is never interpolated into a log
 * line, an error message or a saved artifact. The error paths name the
 * *variable*, never its value.
 */
export function requireKey(names: readonly string[], role: string): Hex {
  for (const name of names) {
    const raw = process.env[name];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const prefixed = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
    if (!isHex(prefixed) || prefixed.length !== 66) {
      throw new ConfigError(
        `${name} is set but is not a 32-byte hex private key. Expected 64 hex characters, ` +
          `with or without a 0x prefix.`,
      );
    }
    return prefixed as Hex;
  }
  throw new ConfigError(
    `No key for the ${role}. Set ${names.join(" or ")} in .env — copy .env.example and fill it in. ` +
      `Read-only runs need no key at all: drop --execute.`,
  );
}

/** True when at least one of these variables holds something. */
export function hasKey(names: readonly string[]): boolean {
  return names.some((name) => (process.env[name] ?? "").trim() !== "");
}

/** The variables each role's key may come from, most specific first. */
export const KEY_NAMES = {
  agent: ["AGENT_PRIVATE_KEY"],
  merchant: ["MERCHANT_PRIVATE_KEY"],
  payer: ["PAYER_PRIVATE_KEY", "PRIVATE_KEY"],
  sweeper: ["SWEEPER_PRIVATE_KEY", "AGENT_PRIVATE_KEY"],
} as const;

/*//////////////////////////////////////////////////////////////
                             NUMBERS
//////////////////////////////////////////////////////////////*/

/** A positive integer from the environment, or the default. */
export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return fallback;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

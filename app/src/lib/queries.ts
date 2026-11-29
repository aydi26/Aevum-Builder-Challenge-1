"use client";

import {
  erc20Abi,
  fiduciaAbi,
  MAX_HOLD_DURATION,
  readHold,
  readHolds,
  readMandate,
  readMandateHeadroom,
  readNextHoldId,
  readSolvency,
  readStats,
  type Hold,
  type Mandate,
  type Solvency,
  type Stats,
} from "@aevum/sdk";
import {useQuery, type UseQueryResult} from "@tanstack/react-query";
import type {Address} from "viem";

import {publicClient, requireVaultAddress, TOKEN_ADDRESS, VAULT_ADDRESS} from "./contracts";

/**
 * Every chain read in the app, as react-query hooks.
 *
 * Two deliberate choices:
 *
 * - **The SDK's read helpers, not `useReadContract`.** They return decoded
 *   structs instead of raw tuples, and the SDK's client batches, so the whole
 *   hold list is a single HTTP round trip. There is no Multicall3 deployment to
 *   lean on here, so wagmi's `useReadContracts` would fan out to N requests.
 * - **No wallet required.** These hooks never touch a connector. That is what
 *   makes `/holds` render real on-chain data for a reviewer with no extension
 *   installed, which is the single highest-value property of this app.
 *
 * Polling, not subscriptions: Aevum publishes no WebSocket. `useFiduciaActivity`
 * additionally invalidates these queries the moment a vault event lands, so the
 * interval is a floor rather than the only refresh path.
 */

/** ~8s against ~1s blocks: live enough to watch, slow enough not to hammer. */
const POLL_MS = 8_000;

/** Namespaced so an invalidation from the activity feed cannot miss a key. */
const keys = {
  all: ["fiducia", VAULT_ADDRESS] as const,
  overview: () => [...keys.all, "overview"] as const,
  holds: () => [...keys.all, "holds"] as const,
  hold: (id: bigint | null) => [...keys.all, "hold", id === null ? null : id.toString()] as const,
  mandate: (merchant: Address | undefined, agent: Address | undefined) =>
    [...keys.all, "mandate", merchant ?? null, agent ?? null] as const,
  funds: (owner: Address | undefined) => [...keys.all, "funds", owner ?? null] as const,
};

/** Invalidate everything vault-shaped. Used by the live event feed. */
export const FIDUCIA_QUERY_ROOT = keys.all;

export type VaultOverview = {
  stats: Stats;
  solvency: Solvency;
  nextHoldId: bigint;
  /** Read off the contract, not assumed, so the expiry picker's ceiling is real. */
  maxHoldDuration: bigint;
  /** The token the vault escrows. Should equal {@link TOKEN_ADDRESS}. */
  token: Address;
  blockNumber: bigint;
};

export function useVaultOverview(): UseQueryResult<VaultOverview> {
  return useQuery({
    queryKey: keys.overview(),
    enabled: VAULT_ADDRESS !== null,
    refetchInterval: POLL_MS,
    queryFn: async (): Promise<VaultOverview> => {
      const vault = requireVault();
      const client = publicClient();
      const [stats, solvency, nextHoldId, maxHoldDuration, token, blockNumber] = await Promise.all([
        readStats(client, vault),
        readSolvency(client, vault),
        readNextHoldId(client, vault),
        client.readContract({address: vault, abi: fiduciaAbi, functionName: "maxHoldDuration"}),
        client.readContract({address: vault, abi: fiduciaAbi, functionName: "token"}),
        client.getBlockNumber(),
      ]);
      return {stats, solvency, nextHoldId, maxHoldDuration, token, blockNumber};
    },
  });
}

/** A hold plus the id it lives at — `Hold` itself carries no id. */
export type IdentifiedHold = Hold & {id: bigint};

export function useHolds(): UseQueryResult<IdentifiedHold[]> {
  return useQuery({
    queryKey: keys.holds(),
    enabled: VAULT_ADDRESS !== null,
    refetchInterval: POLL_MS,
    queryFn: async (): Promise<IdentifiedHold[]> => {
      const vault = requireVault();
      const client = publicClient();
      const next = await readNextHoldId(client, vault);
      // Ids start at 1 and 0 is never valid, so an empty vault reads as `1n`.
      const ids: bigint[] = [];
      for (let id = 1n; id < next; id += 1n) ids.push(id);
      if (ids.length === 0) return [];
      const holds = await readHolds(client, vault, ids);
      return holds.map((hold, index) => ({...hold, id: ids[index]!}));
    },
  });
}

/**
 * One hold by id, for `/holds/[id]`.
 *
 * `nextHoldId` is read alongside it in the same batch because the contract
 * cannot distinguish "never opened" from "opened and then zeroed" — both answer
 * `state: None`. An id at or above `nextHoldId` has genuinely never existed,
 * which is a different sentence to show a reader than a hold that does exist,
 * and the ceiling is what lets the page say which.
 *
 * Deliberately not `useHolds().find(…)`: a shared link should cost two
 * `eth_call`s in one round trip, not one per hold the vault has ever opened.
 */
export type HoldView = {
  /** `null` when the id is at or above `nextHoldId` — it was never opened. */
  hold: IdentifiedHold | null;
  /** The exclusive ceiling on ids that exist. */
  nextHoldId: bigint;
};

export function useHold(id: bigint | null): UseQueryResult<HoldView> {
  return useQuery({
    queryKey: keys.hold(id),
    enabled: VAULT_ADDRESS !== null && id !== null,
    refetchInterval: POLL_MS,
    queryFn: async (): Promise<HoldView> => {
      const vault = requireVault();
      if (id === null) throw new Error("No hold id to read.");
      const client = publicClient();
      const [nextHoldId, hold] = await Promise.all([
        readNextHoldId(client, vault),
        readHold(client, vault, id),
      ]);
      if (id <= 0n || id >= nextHoldId) return {hold: null, nextHoldId};
      return {hold: {...hold, id}, nextHoldId};
    },
  });
}

export type MandateView = {mandate: Mandate; headroom: bigint};

export function useMandateView(
  merchant: Address | undefined,
  agent: Address | undefined,
): UseQueryResult<MandateView> {
  return useQuery({
    queryKey: keys.mandate(merchant, agent),
    enabled: VAULT_ADDRESS !== null && Boolean(merchant) && Boolean(agent),
    refetchInterval: POLL_MS,
    queryFn: async (): Promise<MandateView> => {
      const vault = requireVault();
      if (!merchant || !agent) throw new Error("A mandate needs both a merchant and an agent.");
      const client = publicClient();
      const [mandate, headroom] = await Promise.all([
        readMandate(client, vault, merchant, agent),
        readMandateHeadroom(client, vault, merchant, agent),
      ]);
      return {mandate, headroom};
    },
  });
}

/**
 * The two numbers `authorize` fails on, and the reason this hook exists.
 *
 * ## Measured against the live contracts, not assumed
 *
 * A short allowance does **not** surface as `SafeERC20FailedOperation(token)`
 * here. tUSD8 is a Circle FiatTokenV2 fork whose `transferFrom` reverts with
 * the require string `"ERC20: transfer amount exceeds allowance"`, and OZ v5's
 * `SafeERC20._callOptionalReturn` routes through `Address.functionCall`, which
 * bubbles that string intact — `SafeERC20FailedOperation` is reserved for a
 * token that returns `false` without reverting. So `humanizeTxError` already
 * names it correctly after the fact.
 *
 * ## Which is exactly why the numbers are read up front
 *
 * That string is the *only* answer the chain will give, and tUSD8 checks the
 * allowance **before** the balance. A payer who is both under-approved and
 * under-funded is told the allowance is the problem, approves, and then fails
 * again on the balance. The chain cannot tell those two apart and cannot name
 * the shortfall.
 *
 * Reading `allowance(payer, vault)` and `balanceOf(payer)` here is what lets
 * the UI say which number is short and by how much — and say it before a wallet
 * popup rather than after one.
 */
export type SpendableFunds = {balance: bigint; allowance: bigint};

export function useSpendableFunds(owner: Address | undefined): UseQueryResult<SpendableFunds> {
  return useQuery({
    queryKey: keys.funds(owner),
    enabled: VAULT_ADDRESS !== null && Boolean(owner),
    refetchInterval: POLL_MS,
    queryFn: async (): Promise<SpendableFunds> => {
      const vault = requireVault();
      if (!owner) throw new Error("No account to read balances for.");
      const client = publicClient();
      const [balance, allowance] = await Promise.all([
        client.readContract({
          address: TOKEN_ADDRESS,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [owner],
        }),
        client.readContract({
          address: TOKEN_ADDRESS,
          abi: erc20Abi,
          functionName: "allowance",
          args: [owner, vault],
        }),
      ]);
      return {balance, allowance};
    },
  });
}

/** The contract's ceiling when it is known, the SDK's constant until then. */
export function holdDurationCeiling(overview: VaultOverview | undefined): bigint {
  return overview?.maxHoldDuration ?? MAX_HOLD_DURATION;
}

const requireVault = requireVaultAddress;

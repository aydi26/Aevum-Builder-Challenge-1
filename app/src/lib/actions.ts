"use client";

import {erc20Abi, fiduciaAbi, labelTusd8, shortenHex, type AevumPublicClient} from "@aevum/sdk";
import type {Address, Hash} from "viem";
import type {UseWalletClientReturnType} from "wagmi";

import {requireVaultAddress, TOKEN_ADDRESS} from "./contracts";

/**
 * Every mutation the app can send, as one closed union — and the single place
 * where an ABI, a function name and its arguments meet.
 *
 * ## Why simulate first
 *
 * `humanizeTxError()` can only name a revert when viem hands it a decoded
 * `ContractFunctionRevertedError`, and viem only produces one from a *contract*
 * action that carries the ABI. A bare `sendTransaction` whose gas estimation
 * reverts yields raw hex with no ABI context, so the user would read
 * `0x8baa579f` instead of "Hold #3 has only 0.55 tUSD8 left".
 *
 * So every action is `simulateContract` → `writeContract(request)`:
 *
 *   1. the revert is caught **before** the wallet popup, with its arguments, so
 *      nobody signs a transaction that was always going to fail;
 *   2. the user is not charged gas to discover a rule they could have been told
 *      about;
 *   3. the `request` that comes back is already fully typed and priced by the
 *      wallet — Aevum runs EIP-1559 and nothing here pins a gas field.
 *
 * The switch is exhaustive and each branch concrete, which is what keeps the
 * whole file free of `any` and of ABI casts.
 */
export type FiduciaAction =
  /** ERC-20 approval for the vault — the explicit step before `authorize`. */
  | {kind: "approve"; amount: bigint}
  | {kind: "authorize"; merchant: Address; amount: bigint; expiry: bigint}
  | {kind: "increaseAuthorization"; id: bigint; extra: bigint}
  | {kind: "capture"; id: bigint; amount: bigint}
  | {kind: "captureAndClose"; id: bigint; amount: bigint}
  | {kind: "void"; id: bigint}
  | {kind: "reclaim"; id: bigint}
  | {kind: "grantMandate"; agent: Address; perCaptureCap: bigint; totalCap: bigint; expiry: bigint}
  | {kind: "revokeMandate"; agent: Address};

export type ActionPhase = "checking" | "signing";

type Signer = NonNullable<UseWalletClientReturnType["data"]>;

/** One short sentence naming what is about to happen, for the status panel. */
export function actionTitle(action: FiduciaAction): string {
  switch (action.kind) {
    case "approve":
      return `Approve the vault for ${labelTusd8(action.amount)}`;
    case "authorize":
      return `Hold ${labelTusd8(action.amount)} for ${shortenHex(action.merchant)}`;
    case "increaseAuthorization":
      return `Add ${labelTusd8(action.extra)} to hold #${action.id}`;
    case "capture":
      return `Capture ${labelTusd8(action.amount)} from hold #${action.id}`;
    case "captureAndClose":
      return `Capture ${labelTusd8(action.amount)} and close hold #${action.id}`;
    case "void":
      return `Void hold #${action.id} and return the remainder`;
    case "reclaim":
      return `Reclaim hold #${action.id} for its payer`;
    case "grantMandate":
      return `Grant ${shortenHex(action.agent)} a capped mandate`;
    case "revokeMandate":
      return `Revoke ${shortenHex(action.agent)}'s mandate`;
  }
}

/**
 * Simulate, then sign and broadcast. Resolves with the transaction hash.
 *
 * `onPhase` is what lets the UI say "checking the rules" and "waiting for your
 * signature" as separate, labelled states instead of showing one unlabelled
 * spinner across both.
 */
export async function runFiduciaAction(opts: {
  client: AevumPublicClient;
  wallet: Signer;
  account: Address;
  action: FiduciaAction;
  onPhase: (phase: ActionPhase) => void;
}): Promise<Hash> {
  const {client, wallet, account, action, onPhase} = opts;
  const vault = requireVaultAddress();
  onPhase("checking");

  switch (action.kind) {
    case "approve": {
      // Approval targets the token, not the vault — the one action in this
      // union whose `address` is not the vault.
      const {request} = await client.simulateContract({
        address: TOKEN_ADDRESS,
        abi: erc20Abi,
        functionName: "approve",
        args: [vault, action.amount],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "authorize": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "authorize",
        args: [action.merchant, action.amount, action.expiry],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "increaseAuthorization": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "increaseAuthorization",
        args: [action.id, action.extra],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "capture": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "capture",
        args: [action.id, action.amount],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "captureAndClose": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "captureAndClose",
        args: [action.id, action.amount],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "void": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "void",
        args: [action.id],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "reclaim": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "reclaim",
        args: [action.id],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "grantMandate": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "grantMandate",
        args: [action.agent, action.perCaptureCap, action.totalCap, action.expiry],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }

    case "revokeMandate": {
      const {request} = await client.simulateContract({
        address: vault,
        abi: fiduciaAbi,
        functionName: "revokeMandate",
        args: [action.agent],
        account,
      });
      onPhase("signing");
      return wallet.writeContract(request);
    }
  }
}

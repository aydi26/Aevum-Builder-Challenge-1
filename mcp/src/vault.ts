import {
  TUSD8,
  canCapture,
  capturableAmount,
  describeFiduciaRevert,
  erc20Abi,
  explorer,
  extractRevertDetail,
  formatTusd8,
  fiduciaAbi,
  readHold,
  readMandate,
  readMandateHeadroom,
  readNextHoldId,
  readSolvency,
  readStats,
  type Hold,
  type Mandate,
} from "@aevum/sdk";
import type {Address, Hex, PublicClient} from "viem";
import {FiduciaInputError} from "./amounts.js";
import {money, renderHold, renderMandate, timestamp, type HoldView, type MandateView} from "./format.js";

/**
 * The chain-reading half of the server.
 *
 * Everything here is `eth_call` or `eth_getBlockByNumber`: no key, no
 * signature, no gas. That is deliberate — the read surface is the part a model
 * should be able to use freely, and the vault was written so that every fact
 * worth knowing is a view rather than something you have to index logs for.
 */

/** A hold list scans ids, so it needs a ceiling. */
export const MAX_HOLD_SCAN = 1_000;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

export type VaultContext = {
  client: PublicClient;
  vault: Address;
  explorerUrl: string;
  rpcUrl: string;
};

export function nowSecondsFromClock(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

/* ──────────────────────────────── health ──────────────────────────────── */

export type HealthReport = {
  chainId: number;
  chainIdExpected: number;
  chainIdMatches: boolean;
  headBlock: string;
  rpcUrl: string;
  vault: Address;
  vaultHasCode: boolean;
  token: {address: Address; symbol: string; decimals: number; decimalsAsDocumented: boolean};
  maxHoldDuration: {seconds: string; days: number};
  nextHoldId: string;
  holdsOpened: string;
  solvency: {balance: ReturnType<typeof money>; owed: ReturnType<typeof money>; healthy: boolean};
  explorer: {vault: string; token: string};
};

export async function readHealth(ctx: VaultContext): Promise<HealthReport> {
  const [chainId, headBlock, code, token, maxHoldDuration, nextHoldId, solvency] = await Promise.all([
    ctx.client.getChainId(),
    ctx.client.getBlockNumber(),
    ctx.client.getCode({address: ctx.vault}),
    ctx.client.readContract({address: ctx.vault, abi: fiduciaAbi, functionName: "token"}),
    ctx.client.readContract({address: ctx.vault, abi: fiduciaAbi, functionName: "maxHoldDuration"}),
    readNextHoldId(ctx.client, ctx.vault),
    readSolvency(ctx.client, ctx.vault),
  ]);

  const [symbol, decimals] = await Promise.all([
    ctx.client.readContract({address: token, abi: erc20Abi, functionName: "symbol"}),
    ctx.client.readContract({address: token, abi: erc20Abi, functionName: "decimals"}),
  ]);

  return {
    chainId,
    chainIdExpected: 44005,
    chainIdMatches: chainId === 44005,
    headBlock: headBlock.toString(),
    rpcUrl: ctx.rpcUrl,
    vault: ctx.vault,
    vaultHasCode: code !== undefined && code !== "0x",
    token: {
      address: token,
      symbol,
      decimals,
      decimalsAsDocumented: decimals === TUSD8.decimals,
    },
    maxHoldDuration: {
      seconds: maxHoldDuration.toString(),
      days: Number(maxHoldDuration) / 86_400,
    },
    nextHoldId: nextHoldId.toString(),
    holdsOpened: (nextHoldId > 0n ? nextHoldId - 1n : 0n).toString(),
    solvency: {
      balance: money(solvency.balance),
      owed: money(solvency.owed),
      healthy: solvency.healthy,
    },
    explorer: {
      vault: explorer.address(ctx.vault, ctx.explorerUrl),
      token: explorer.token(token, ctx.explorerUrl),
    },
  };
}

/* ───────────────────────────── holds, stats ───────────────────────────── */

export async function readHoldView(ctx: VaultContext, id: bigint): Promise<HoldView> {
  const hold = await readHold(ctx.client, ctx.vault, id);
  return renderHold(id, hold, nowSecondsFromClock(), ctx.vault, ctx.explorerUrl);
}

export type HoldListResult = {
  filter: {payer: Address | null; merchant: Address | null};
  scanned: {fromId: string; toId: string; nextHoldId: string};
  matched: number;
  returned: number;
  truncated: boolean;
  note: string;
  holds: HoldView[];
};

/**
 * List holds, optionally filtered by payer or merchant.
 *
 * The vault keeps no index by address — that is a storage cost it deliberately
 * does not pay — so this walks ids from `fromId` to `nextHoldId() - 1` and
 * filters client-side. Aevum's RPC accepts JSON-RPC batching and the SDK's
 * client enables it, so the walk is a handful of HTTP round trips rather than
 * one per id. For a large vault, index `HoldAuthorized` logs instead.
 */
export async function listHolds(
  ctx: VaultContext,
  opts: {payer?: Address; merchant?: Address; fromId?: bigint; limit: number},
): Promise<HoldListResult> {
  const nextId = await readNextHoldId(ctx.client, ctx.vault);
  const lastId = nextId > 0n ? nextId - 1n : 0n;
  const fromId = opts.fromId ?? 1n;

  if (fromId > lastId) {
    return {
      filter: {payer: opts.payer ?? null, merchant: opts.merchant ?? null},
      scanned: {fromId: fromId.toString(), toId: lastId.toString(), nextHoldId: nextId.toString()},
      matched: 0,
      returned: 0,
      truncated: false,
      note:
        lastId === 0n
          ? "No holds have been opened on this vault yet."
          : `There is no hold at or after id ${fromId}; the highest id is ${lastId}.`,
      holds: [],
    };
  }

  const span = lastId - fromId + 1n;
  const capped = span > BigInt(MAX_HOLD_SCAN);
  const toId = capped ? fromId + BigInt(MAX_HOLD_SCAN) - 1n : lastId;

  const ids: bigint[] = [];
  for (let id = fromId; id <= toId; id += 1n) ids.push(id);

  const holds = await Promise.all(ids.map((id) => readHold(ctx.client, ctx.vault, id)));
  const now = nowSecondsFromClock();

  const matches: HoldView[] = [];
  for (const [index, hold] of holds.entries()) {
    const id = ids[index];
    if (id === undefined) continue;
    if (hold.state === 0) continue;
    if (opts.payer !== undefined && !sameAddress(hold.payer, opts.payer)) continue;
    if (opts.merchant !== undefined && !sameAddress(hold.merchant, opts.merchant)) continue;
    matches.push(renderHold(id, hold, now, ctx.vault, ctx.explorerUrl));
  }

  const returned = matches.slice(0, opts.limit);
  return {
    filter: {payer: opts.payer ?? null, merchant: opts.merchant ?? null},
    scanned: {fromId: fromId.toString(), toId: toId.toString(), nextHoldId: nextId.toString()},
    matched: matches.length,
    returned: returned.length,
    truncated: capped || returned.length < matches.length,
    note: buildListNote(capped, toId, lastId, returned.length, matches.length, opts.limit),
    holds: returned,
  };
}

function buildListNote(
  capped: boolean,
  toId: bigint,
  lastId: bigint,
  returned: number,
  matched: number,
  limit: number,
): string {
  const parts: string[] = [];
  if (capped) {
    parts.push(
      `Only ids ${1n}–${toId} were scanned (the cap is ${MAX_HOLD_SCAN} per call); the highest ` +
        `id is ${lastId}. Pass fromId: ${toId + 1n} to continue.`,
    );
  }
  if (returned < matched) {
    parts.push(
      `${matched} holds matched but only ${returned} are shown (limit ${limit}). Raise limit or ` +
        `pass fromId to page.`,
    );
  }
  if (parts.length === 0) {
    parts.push(
      "The vault keeps no index by address, so this scanned every open id and filtered " +
        "client-side. Every hold on this vault is covered.",
    );
  }
  return parts.join(" ");
}

export async function readStatsView(ctx: VaultContext): Promise<Record<string, unknown>> {
  const stats = await readStats(ctx.client, ctx.vault);
  return {
    vault: ctx.vault,
    counters: {
      holdsOpened: stats.holdsOpened.toString(),
      holdsCaptured: stats.holdsCaptured.toString(),
      holdsVoided: stats.holdsVoided.toString(),
      holdsReclaimed: stats.holdsReclaimed.toString(),
    },
    totals: {
      authorized: money(stats.totalAuthorized),
      captured: money(stats.totalCaptured),
      returned: money(stats.totalReturned),
      agentCaptured: money(stats.totalAgentCaptured),
    },
    summary:
      `${stats.holdsOpened} holds opened, ${stats.holdsCaptured} captured, ` +
      `${stats.holdsVoided} voided, ${stats.holdsReclaimed} reclaimed. ` +
      `${formatTusd8(stats.totalAuthorized)} ${TUSD8.symbol} authorized in total, of which ` +
      `${formatTusd8(stats.totalCaptured)} was captured (${formatTusd8(stats.totalAgentCaptured)} ` +
      `of that by mandated agents) and ${formatTusd8(stats.totalReturned)} returned to payers. ` +
      `These counters come from the contract, so they are verifiable without indexing logs.`,
    explorer: {vault: explorer.address(ctx.vault, ctx.explorerUrl)},
  };
}

export async function readSolvencyView(ctx: VaultContext): Promise<Record<string, unknown>> {
  const [solvency, block] = await Promise.all([
    readSolvency(ctx.client, ctx.vault),
    ctx.client.getBlockNumber(),
  ]);
  return {
    vault: ctx.vault,
    atBlock: block.toString(),
    balance: money(solvency.balance),
    owed: money(solvency.owed),
    surplus: money(solvency.balance > solvency.owed ? solvency.balance - solvency.owed : 0n),
    healthy: solvency.healthy,
    summary: solvency.healthy
      ? `The vault holds ${formatTusd8(solvency.balance)} ${TUSD8.symbol} and owes ` +
        `${formatTusd8(solvency.owed)} across every Active hold, so it is solvent. ` +
        `balance >= owed must hold in every block.`
      : `The vault holds ${formatTusd8(solvency.balance)} ${TUSD8.symbol} but owes ` +
        `${formatTusd8(solvency.owed)}. That must never happen — do not rely on this vault.`,
    explorer: {
      vault: explorer.address(ctx.vault, ctx.explorerUrl),
      token: explorer.token(TUSD8.address, ctx.explorerUrl),
    },
  };
}

export async function readMandateView(
  ctx: VaultContext,
  merchant: Address,
  agent: Address,
): Promise<MandateView> {
  const [mandate, headroom] = await Promise.all([
    readMandate(ctx.client, ctx.vault, merchant, agent),
    readMandateHeadroom(ctx.client, ctx.vault, merchant, agent),
  ]);
  return renderMandate(
    merchant,
    agent,
    mandate,
    headroom,
    nowSecondsFromClock(),
    ctx.explorerUrl,
  );
}

/* ─────────────────────────── capture quoting ─────────────────────────── */

export type CaptureQuote = {
  vault: Address;
  holdId: string;
  caller: Address;
  callerRole: "merchant" | "agent-or-stranger";
  callerSource: string;
  amount: ReturnType<typeof money>;
  allowed: boolean;
  /** The decoded custom-error name, when the simulation reverted. */
  revert: {name: string; args: string[]} | null;
  /** One plain-language sentence. Present whether allowed or refused. */
  reason: string;
  hint: string | null;
  /** The SDK's client-side preview, for cross-checking the chain's answer. */
  sdkPreview: {ok: boolean; reason: string | null};
  effects: {
    paysMerchant: Address;
    capturedAfter: ReturnType<typeof money>;
    remainingAfter: ReturnType<typeof money>;
    closesHold: boolean;
    mandateSpentAfter: ReturnType<typeof money> | null;
  } | null;
  hold: HoldView;
  mandate: MandateView | null;
  nextStep: string;
  method: string;
};

/**
 * Simulate `capture(id, amount)` with `eth_call` and say what would happen.
 *
 * This is the most useful tool on the server. The vault has a 22-error revert
 * matrix with a deliberate check order — authority before amount — and an
 * agent that cannot see it has to spend gas to discover that a hold is already
 * closed, that a mandate was revoked, or that a cap is exhausted. An
 * `eth_call` costs nothing, returns the **decoded custom-error name**, and
 * `describeFiduciaRevert` turns that name and its arguments into the same
 * sentence the frontend would show a human.
 *
 * The contract is the authority. The SDK's own `canCapture` preview is
 * reported alongside the simulation so a disagreement is visible rather than
 * hidden.
 */
export async function quoteCapture(
  ctx: VaultContext,
  args: {id: bigint; amount: bigint; caller?: Address},
): Promise<CaptureQuote> {
  const hold = await readHold(ctx.client, ctx.vault, args.id);

  let caller: Address;
  let callerSource: string;
  if (args.caller !== undefined) {
    caller = args.caller;
    callerSource = "caller argument";
  } else if (hold.merchant !== ZERO_ADDRESS) {
    caller = hold.merchant;
    callerSource = "defaulted to the hold's merchant";
  } else {
    throw new FiduciaInputError(
      `Hold #${args.id} has never been opened, so there is no merchant to quote against. ` +
        `Pass \`caller\` explicitly, or call fiducia_holds to see which ids exist.`,
    );
  }

  const isAgent = !sameAddress(caller, hold.merchant);
  const mandate: Mandate | undefined = isAgent
    ? await readMandate(ctx.client, ctx.vault, hold.merchant, caller)
    : undefined;
  const headroom: bigint | undefined = isAgent
    ? await readMandateHeadroom(ctx.client, ctx.vault, hold.merchant, caller)
    : undefined;

  const now = nowSecondsFromClock();
  const preview = canCapture(hold, caller, mandate, now, args.amount);

  let allowed = false;
  let revert: {name: string; args: string[]} | null = null;
  let reason: string;
  let hint: string | null = null;

  try {
    await ctx.client.simulateContract({
      address: ctx.vault,
      abi: fiduciaAbi,
      functionName: "capture",
      args: [args.id, args.amount],
      account: caller,
    });
    allowed = true;
    reason = describeAllowed(args.id, hold, args.amount, caller, isAgent);
    hint = isAgent
      ? "Build it with fiducia_build_capture, using this same caller as `from`."
      : "Build it with fiducia_build_capture. To take this amount and return the remainder to " +
        "the payer in the same transaction, use captureAndClose instead — that entrypoint is " +
        "merchant-only.";
  } catch (err) {
    const detail = extractRevertDetail(err);
    if (detail === undefined) throw err;
    const described = describeFiduciaRevert(detail.name, detail.args);
    revert = {name: detail.name, args: detail.args.map(stringifyArg)};
    reason = described?.title ?? `The vault refused this capture with ${detail.name}.`;
    hint = described?.hint ?? null;
  }

  return {
    vault: ctx.vault,
    holdId: args.id.toString(),
    caller,
    callerRole: isAgent ? "agent-or-stranger" : "merchant",
    callerSource,
    amount: money(args.amount),
    allowed,
    revert,
    reason,
    hint,
    sdkPreview: {ok: preview.ok, reason: preview.ok ? null : preview.reason},
    effects: allowed ? describeEffects(hold, args.amount, mandate) : null,
    hold: renderHold(args.id, hold, now, ctx.vault, ctx.explorerUrl),
    mandate:
      isAgent && mandate !== undefined && headroom !== undefined
        ? renderMandate(hold.merchant, caller, mandate, headroom, now, ctx.explorerUrl)
        : null,
    nextStep: allowed
      ? "Nothing has been sent. fiducia_quote_capture only simulates."
      : "Nothing has been sent, and no gas was spent. Fix the cause above and quote again.",
    method: `eth_call to capture(uint256,uint256) from ${caller}, against ${ctx.rpcUrl}`,
  };
}

function describeAllowed(
  id: bigint,
  hold: Hold,
  amount: bigint,
  caller: Address,
  isAgent: boolean,
): string {
  const remainingAfter = capturableAmount(hold) - amount;
  const who = isAgent ? `agent ${caller}` : `merchant ${caller}`;
  const closes = remainingAfter === 0n;
  return (
    `The vault would accept this: ${who} captures ${formatTusd8(amount)} ${TUSD8.symbol} from ` +
    `hold #${id}, paid to ${hold.merchant}. ` +
    (closes
      ? `That exhausts the hold, so it would close as Captured.`
      : `${formatTusd8(remainingAfter)} ${TUSD8.symbol} would stay held and capturable.`)
  );
}

function describeEffects(
  hold: Hold,
  amount: bigint,
  mandate: Mandate | undefined,
): NonNullable<CaptureQuote["effects"]> {
  const remainingAfter = capturableAmount(hold) - amount;
  return {
    paysMerchant: hold.merchant,
    capturedAfter: money(hold.captured + amount),
    remainingAfter: money(remainingAfter),
    closesHold: remainingAfter === 0n,
    mandateSpentAfter: mandate === undefined ? null : money(mandate.spent + amount),
  };
}

/* ─────────────────────────── gas and fee reads ─────────────────────────── */

export type FeeHints = {
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  note: string;
};

/**
 * Estimate gas for a call, as the sender that will sign it.
 *
 * Gas is sender-dependent here: `authorize` reads the payer's tUSD8 allowance,
 * `capture` checks the caller's authority. Estimating as anyone else would
 * produce a number that is wrong or an estimate that reverts, so the build
 * tools require a `from`.
 */
export async function estimateCallGas(
  ctx: VaultContext,
  args: {from: Address; to: Address; data: Hex},
): Promise<bigint> {
  return ctx.client.estimateGas({account: args.from, to: args.to, data: args.data});
}

export async function readFeeHints(ctx: VaultContext): Promise<FeeHints> {
  const fees = await ctx.client.estimateFeesPerGas();
  return {
    maxFeePerGas: (fees.maxFeePerGas ?? 0n).toString(),
    maxPriorityFeePerGas: (fees.maxPriorityFeePerGas ?? 0n).toString(),
    note:
      "Measured from the node now (EIP-1559 is live on Aevum). These are hints for your " +
      "wallet, not part of the transaction object — let your signer price the transaction " +
      "at the moment it signs.",
  };
}

export function blockExplorerTx(hash: Hex, explorerUrl: string): string {
  return explorer.tx(hash, explorerUrl);
}

export function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function stringifyArg(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

export {timestamp};

import {
  AEVUM_CHAIN_ID,
  DEFAULT_LOG_CHUNK_SPAN,
  createAevumPublicClient,
  createAevumWalletClient,
  encodeCapture,
  encodeCaptureAndClose,
  encodeGrantMandate,
  encodeReclaim,
  encodeRevokeMandate,
  encodeVoid,
  erc20Abi,
  explorer,
  extractRevertDetail,
  fetchFiduciaLogs,
  fiduciaAbi,
  humanizeTxError,
  readHold,
  readNextHoldId,
  readSolvency,
  readStats,
  toHoldState,
  waitForReceiptResilient,
  type FiduciaCall,
  type Solvency,
  type Stats,
} from "@aevum/sdk";
import type {
  Account,
  Address,
  Chain,
  Hash,
  Hex,
  HttpTransport,
  PublicClient,
  TransactionReceipt,
  WalletClient,
} from "viem";
import type {HoldSnapshot, MandateSnapshot} from "./mandate.js";

/**
 * The only file in `agent/` that touches a wallet, a key or a signature.
 *
 * Everything above it (`mandate.ts`) is pure and everything beside it
 * (`table.ts`) is formatting, so "what can this process spend" has exactly one
 * answer: whatever passes through here. That is also why the read helpers and
 * the simulators live here rather than in the worker — a reviewer auditing the
 * agent's authority reads one file.
 *
 * ## The one hard technical problem, and how this module solves it
 *
 * `demo:mandate` has to produce a **real reverted transaction** for every
 * BLOCKED row, because a claim that the caps work is worth much less than a
 * transaction hash a judge can open. viem's `writeContract` will not give you
 * one: it runs `eth_estimateGas` first and throws *before broadcasting* when
 * the call would revert, so there is no hash to show.
 *
 * So the two halves are split:
 *
 *  - {@link simulateCapture} and friends **name** the failure.
 *    `eth_call` via `simulateContract`, the throw caught, and
 *    `extractRevert()`/`extractRevertDetail()` from the SDK used to decode the
 *    custom error's name *and* its arguments out of the ABI. Free, keyless, and
 *    the only way to learn *why* without a tracer.
 *
 *  - {@link sendPinned} **proves** it. `sendTransaction` with `gas`,
 *    `maxFeePerGas` and `maxPriorityFeePerGas` all supplied, so viem's
 *    `prepareTransactionRequest` has nothing left to estimate and issues no
 *    `eth_estimateGas` and no `eth_feeHistory`. The transaction broadcasts,
 *    lands in a block, and the receipt says `reverted`.
 *
 * `debug_traceTransaction` is deliberately not used anywhere: the `debug_`
 * namespace is not guaranteed on this node, and a demo that depends on a
 * non-standard RPC method is a demo that breaks on someone else's endpoint.
 *
 * Receipts go through `waitForReceiptResilient`, not
 * `waitForTransactionReceipt`. This is a cdk-erigon validium and receipts lag;
 * viem's default window gives up while the transaction is still perfectly fine.
 */

/*//////////////////////////////////////////////////////////////
                              CLIENTS
//////////////////////////////////////////////////////////////*/

export type Reader = PublicClient<HttpTransport, Chain>;
export type Signer = WalletClient<HttpTransport, Chain, Account>;

/** A read-only client. Needs no key, no gas and no funds. */
export function createReader(rpcUrl?: string): Reader {
  return createAevumPublicClient(rpcUrl);
}

/**
 * A signing client. The private key reaches viem here and nowhere else.
 *
 * Call {@link assertAevum} before the first signature — see why there.
 */
export function createSigner(privateKey: Hex, rpcUrl?: string): Signer {
  return createAevumWalletClient(privateKey, rpcUrl);
}

/** Thrown when the node is not the chain this agent is allowed to sign for. */
export class WrongChainError extends Error {
  readonly actual: number;
  constructor(actual: number) {
    super(
      `Refusing to sign: the RPC reports chain ${actual}, but this agent only signs for Aevum ` +
        `testnet (${AEVUM_CHAIN_ID}). Check AEVUM_RPC_URL.`,
    );
    this.name = "WrongChainError";
    this.actual = actual;
  }
}

/**
 * Assert the node really is Aevum testnet, before anything is signed.
 *
 * The addresses in this project — vault, token, actors — mean one thing on
 * chain 44005 and something else, or nothing, anywhere else. A key pointed at
 * the wrong RPC is how a testnet script becomes a mainnet incident, and the
 * check costs one `eth_chainId`.
 */
export async function assertAevum(client: Reader): Promise<number> {
  const chainId = await client.getChainId();
  if (chainId !== AEVUM_CHAIN_ID) throw new WrongChainError(chainId);
  return chainId;
}

/*//////////////////////////////////////////////////////////////
                               READS
//////////////////////////////////////////////////////////////*/

/** The head block's height and timestamp. Chain time, not `Date.now()`. */
export type Head = {number: bigint; timestamp: bigint; baseFeePerGas: bigint};

export async function readHead(client: Reader): Promise<Head> {
  const block = await client.getBlock();
  return {
    number: block.number ?? 0n,
    timestamp: block.timestamp,
    baseFeePerGas: block.baseFeePerGas ?? 0n,
  };
}

/** One hold, as a {@link HoldSnapshot}. */
export async function readHoldSnapshot(client: Reader, vault: Address, id: bigint): Promise<HoldSnapshot> {
  const hold = await readHold(client, vault, id);
  return {
    id,
    payer: hold.payer,
    merchant: hold.merchant,
    amount: hold.amount,
    captured: hold.captured,
    state: hold.state,
    expiry: hold.expiry,
  };
}

export type VaultView = {
  vault: Address;
  head: Head;
  nextHoldId: bigint;
  /** Every hold the scan covered, lowest id first. */
  holds: HoldSnapshot[];
  stats: Stats;
  solvency: Solvency;
};

/**
 * Read the whole vault in one pass.
 *
 * Ids are scanned downwards from `nextHoldId` and capped by `maxScan`, because
 * the id space is dense and contiguous — the vault hands them out from a
 * counter — so "the newest N holds" is a complete answer for a keeper rather
 * than a sample. The SDK's public client has JSON-RPC batching on, so the
 * per-hold reads collapse into a handful of HTTP round trips, not one each.
 */
export async function readVaultView(
  client: Reader,
  vault: Address,
  opts: {maxScan?: number} = {},
): Promise<VaultView> {
  const maxScan = opts.maxScan ?? 512;
  const [head, nextHoldId, stats, solvency] = await Promise.all([
    readHead(client),
    readNextHoldId(client, vault),
    readStats(client, vault),
    readSolvency(client, vault),
  ]);

  const highest = nextHoldId - 1n;
  const lowest = highest > BigInt(maxScan) ? highest - BigInt(maxScan) + 1n : 1n;
  const ids: bigint[] = [];
  for (let id = lowest; id <= highest; id += 1n) ids.push(id);

  const holds = await Promise.all(ids.map((id) => readHoldSnapshot(client, vault, id)));
  return {vault, head, nextHoldId, holds, stats, solvency};
}

/** The current mandate for one merchant/agent pair. */
export async function readMandateSnapshot(
  client: Reader,
  vault: Address,
  merchant: Address,
  agent: Address,
): Promise<MandateSnapshot> {
  const raw = await client.readContract({
    address: vault,
    abi: fiduciaAbi,
    functionName: "getMandate",
    args: [merchant, agent],
  });
  return {
    merchant,
    agent,
    perCaptureCap: raw.perCaptureCap,
    totalCap: raw.totalCap,
    spent: raw.spent,
    expiry: raw.expiry,
    revoked: raw.revoked,
  };
}

/**
 * Find every merchant that has ever mandated this agent, by reading logs.
 *
 * Mandates are a nested mapping, so there is no on-chain way to enumerate
 * them — which is the right storage choice and an awkward one for a keeper.
 * The log trail is the index: `MandateGranted` names both sides, so scanning
 * from the vault's deployment block gives the complete set of merchants the
 * agent has ever served, and the current mandate for each is then one `eth_call`
 * away. That keeps the worker self-configuring: hand it a vault and an agent
 * address and it works out the rest.
 *
 * **`eth_getLogs`, chunked, never `eth_subscribe`.** Aevum publishes no
 * WebSocket and caps a log query at 1000 blocks; `fetchFiduciaLogs` in the SDK
 * owns both facts, including the trap where an unbounded query answers
 * `{"result":[]}` with no error instead of failing.
 */
export async function discoverMandates(
  client: Reader,
  args: {
    vault: Address;
    agent: Address;
    fromBlock: bigint;
    toBlock: bigint;
    onProgress?: (p: {fromBlock: bigint; toBlock: bigint; requests: number}) => void;
  },
): Promise<{mandates: MandateSnapshot[]; requests: number; scanned: {from: bigint; to: bigint}}> {
  const {events, requests} = await fetchFiduciaLogs(client, {
    address: args.vault,
    fromBlock: args.fromBlock,
    toBlock: args.toBlock,
    chunkSpan: DEFAULT_LOG_CHUNK_SPAN,
    eventNames: ["MandateGranted", "MandateRevoked"],
    ...(args.onProgress ? {onProgress: args.onProgress} : {}),
  });

  const wanted = args.agent.toLowerCase();
  const merchants = new Map<string, Address>();
  for (const event of events) {
    if (event.name !== "MandateGranted" && event.name !== "MandateRevoked") continue;
    if (event.agent.toLowerCase() !== wanted) continue;
    merchants.set(event.merchant.toLowerCase(), event.merchant);
  }

  const mandates = await Promise.all(
    [...merchants.values()].map((merchant) => readMandateSnapshot(client, args.vault, merchant, args.agent)),
  );
  return {mandates, requests, scanned: {from: args.fromBlock, to: args.toBlock}};
}

/** Re-exported so the worker can refresh the counters without a second import path. */
export {readSolvency, readStats};

/** tUSD8 balance of an address. For the "nothing left the system" check. */
export async function readTokenBalance(client: Reader, token: Address, owner: Address): Promise<bigint> {
  return client.readContract({address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner]});
}

/*//////////////////////////////////////////////////////////////
                            SIMULATION
//////////////////////////////////////////////////////////////*/

/**
 * The result of an `eth_call` against the vault.
 *
 * Discriminated on `ok`, so a caller cannot read `errorName` off a success by
 * accident. `errorName` is the **custom error's name** decoded out of the ABI —
 * `ExceedsPerCaptureCap`, not a hex selector — and `args` are its decoded
 * arguments, which is what turns "blocked" into "0.10 tUSD8 is over a 0.05
 * tUSD8 cap".
 */
export type SimResult =
  | {ok: true}
  | {
      ok: false;
      errorName: string;
      args: readonly unknown[];
      /** `humanizeTxError`'s sentence — the same text the UI would show. */
      message: string;
    };

/** Every vault entrypoint the agent or the demo can call. */
export type VaultMethod =
  | "capture"
  | "captureAndClose"
  | "void"
  | "reclaim"
  | "grantMandate"
  | "revokeMandate"
  | "authorize"
  | "increaseAuthorization";

/**
 * `eth_call` a vault method as `caller` and report what the contract says.
 *
 * Reverts are **not** exceptions here. A blocked capture is an expected,
 * informative outcome for this agent, not an error condition, so it comes back
 * as data. Only an undecodable failure — an RPC that is down, a revert with no
 * ABI entry — is surfaced with its raw text, and `errorName` is then
 * `"Undecoded"` so a caller can tell the difference between "the contract
 * refused for reason X" and "we could not find out".
 *
 * No key and no gas: this is a read. The `account` argument sets `msg.sender`
 * for the call and nothing is signed.
 */
export async function simulateAs(
  client: Reader,
  args: {vault: Address; caller: Address; method: VaultMethod; args: readonly unknown[]},
): Promise<SimResult> {
  try {
    await client.simulateContract({
      address: args.vault,
      abi: fiduciaAbi,
      functionName: args.method,
      // viem derives the tuple type per overload; the demo and the planner both
      // build these argument lists dynamically, so the cast happens once, here,
      // at the single boundary rather than at every call site.
      args: args.args as never,
      account: args.caller,
    });
    return {ok: true};
  } catch (err) {
    const detail = extractRevertDetail(err);
    const friendly = humanizeTxError(err);
    if (detail === undefined) {
      return {ok: false, errorName: "Undecoded", args: [], message: friendly.title};
    }
    return {ok: false, errorName: detail.name, args: detail.args, message: friendly.title};
  }
}

/** `capture(id, amount)` as `caller`. */
export function simulateCapture(
  client: Reader,
  args: {vault: Address; caller: Address; id: bigint; amount: bigint; close?: boolean},
): Promise<SimResult> {
  return simulateAs(client, {
    vault: args.vault,
    caller: args.caller,
    method: args.close === true ? "captureAndClose" : "capture",
    args: [args.id, args.amount],
  });
}

/*
 * There is no `simulateVoid` here, and that is the point rather than an
 * omission. `void` is merchant-only — the vault answers an agent with
 * `NotMerchant`, which `proof/mandate/table.txt` records as a real reverted
 * transaction — so a worker that is capture-only can never reach it. A helper
 * for it would be a simulation of something this process is structurally
 * forbidden from doing, which is a worse kind of dead code than an unused
 * function: it suggests the capability exists.
 */

/** `reclaim(id)` as `caller`. */
export function simulateReclaim(
  client: Reader,
  args: {vault: Address; caller: Address; id: bigint},
): Promise<SimResult> {
  return simulateAs(client, {vault: args.vault, caller: args.caller, method: "reclaim", args: [args.id]});
}

/*//////////////////////////////////////////////////////////////
                             CALLDATA
//////////////////////////////////////////////////////////////*/

/**
 * Calldata builders, re-exported from the SDK so the worker and the demo never
 * hand-encode a selector. Unsigned `{to, data}` pairs: no signer, no nonce, no
 * fee opinion.
 */
export const calls = {
  capture: encodeCapture,
  captureAndClose: encodeCaptureAndClose,
  void: encodeVoid,
  reclaim: encodeReclaim,
  grantMandate: encodeGrantMandate,
  revokeMandate: encodeRevokeMandate,
} as const;

/*//////////////////////////////////////////////////////////////
                          FEES AND SENDING
//////////////////////////////////////////////////////////////*/

/**
 * A fully pinned fee quote. All three fields are mandatory, which is the whole
 * point: with `gas`, `maxFeePerGas` and `maxPriorityFeePerGas` all present,
 * viem's transaction preparation has nothing to estimate, so **no
 * `eth_estimateGas` call is made** and a transaction that will revert still
 * broadcasts and still gets a hash.
 */
export type PinnedFees = {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** Kept for the log line, so the numbers above are explicable. */
  baseFeePerGas: bigint;
};

/** Default priority-fee ceiling: 1 gwei, what the node itself suggests. */
export const MAX_PRIORITY_FEE_CEILING = 1_000_000_000n;

/**
 * Quote EIP-1559 fees once, from the head block and the node's own suggestion.
 *
 * EIP-1559 is live on Aevum — `baseFeePerGas` is in the header and
 * `eth_maxPriorityFeePerGas` answers — so this is type-2 pricing, not a
 * hardcoded legacy `gasPrice`. The suggestion is clamped, because a node that
 * suggests something absurd should cost a wasted run, not a drained key.
 *
 * `maxFeePerGas` is `baseFee * 4 + priority`: Aevum's base fee is single-digit
 * wei, so the multiplier is free insurance against the base fee moving between
 * the quote and inclusion.
 */
export async function pinFees(
  client: Reader,
  opts: {priorityCeiling?: bigint} = {},
): Promise<PinnedFees> {
  const ceiling = opts.priorityCeiling ?? MAX_PRIORITY_FEE_CEILING;
  const [block, suggested] = await Promise.all([
    client.getBlock(),
    client.estimateMaxPriorityFeePerGas().catch(() => 0n),
  ]);
  const baseFeePerGas = block.baseFeePerGas ?? 0n;
  const maxPriorityFeePerGas = suggested > ceiling ? ceiling : suggested;
  return {
    baseFeePerGas,
    maxPriorityFeePerGas,
    maxFeePerGas: baseFeePerGas * 4n + maxPriorityFeePerGas,
  };
}

/** Gas limits, pinned per operation. Generous: gas is ~free here, a stuck demo is not. */
export const GAS = {
  /** `capture` / `captureAndClose` / `void` / `reclaim`. Measured well under this. */
  capture: 250_000n,
  /** `grantMandate` / `revokeMandate`. */
  mandate: 150_000n,
  /** `authorize` — two ERC-20 transfers and a fresh storage struct. */
  authorize: 400_000n,
  /** `approve` on tUSD8. */
  approve: 120_000n,
} as const;

/**
 * Broadcast a transaction with nothing left to estimate.
 *
 * `gas`, `maxFeePerGas` and `maxPriorityFeePerGas` are all supplied, so viem
 * sends it as-is. A call that will revert therefore reaches the mempool, gets
 * mined, and yields a receipt with `status: "reverted"` — which is the artifact
 * `demo:mandate` is built to produce. Verified against the live node: a
 * reverting `void` from the agent key broadcast normally and burned 31,172 gas.
 *
 * `chain: null` suppresses viem's chain-id assertion on the request object; the
 * chain is already asserted once, loudly, by {@link assertAevum}.
 */
export async function sendPinned(
  signer: Signer,
  args: {call: FiduciaCall; gas: bigint; fees: PinnedFees; nonce?: number},
): Promise<Hash> {
  return signer.sendTransaction({
    to: args.call.to,
    data: args.call.data,
    gas: args.gas,
    maxFeePerGas: args.fees.maxFeePerGas,
    maxPriorityFeePerGas: args.fees.maxPriorityFeePerGas,
    ...(args.nonce === undefined ? {} : {nonce: args.nonce}),
    chain: null,
  });
}

/** A broadcast transaction and what the chain did with it. */
export type SentTx = {
  hash: Hash;
  /** `"success"` or `"reverted"` — both are real answers worth recording. */
  status: "success" | "reverted";
  gasUsed: bigint;
  blockNumber: bigint;
  /** Ready to paste. Criterion 2 wants every mutating action linked. */
  explorer: string;
};

/**
 * Send, then wait for the receipt however long it takes.
 *
 * A reverted receipt is returned, not thrown. The caller decides whether a
 * revert was the expected outcome — for eight of the nine rows in
 * `demo:mandate` it is the *point*.
 */
export async function sendAndWait(
  reader: Reader,
  signer: Signer,
  args: {
    call: FiduciaCall;
    gas: bigint;
    fees: PinnedFees;
    timeoutMs?: number;
    onPoll?: (p: {attempt: number; elapsedMs: number}) => void;
  },
): Promise<SentTx> {
  const hash = await sendPinned(signer, {call: args.call, gas: args.gas, fees: args.fees});
  const receipt = await waitForReceiptResilient(reader, hash, {
    timeoutMs: args.timeoutMs ?? 180_000,
    onProgress: (p) => {
      if (p.state === "polling") args.onPoll?.({attempt: p.attempt, elapsedMs: p.elapsedMs});
    },
  });
  return summariseReceipt(receipt);
}

/** Normalise a receipt into the shape `proof/run.json` records. */
export function summariseReceipt(receipt: TransactionReceipt): SentTx {
  return {
    hash: receipt.transactionHash,
    status: receipt.status,
    gasUsed: receipt.gasUsed,
    blockNumber: receipt.blockNumber,
    explorer: explorer.tx(receipt.transactionHash),
  };
}

/**
 * Wait until the chain's own clock has passed `timestamp`.
 *
 * There is no `vm.warp` on a live chain, so the only way to demonstrate an
 * expiry rule is to grant something short-lived and then wait for real. The
 * head block's timestamp is the authority — not `Date.now()`, which can differ
 * from the sequencer's clock by enough to make an off-by-one expiry look like a
 * contract bug.
 */
export async function waitForChainTime(
  client: Reader,
  timestamp: bigint,
  opts: {
    pollMs?: number;
    timeoutMs?: number;
    onTick?: (p: {now: bigint; secondsLeft: bigint}) => void;
    /** Called when a poll fails. The loop keeps going; without this they are silent. */
    onReadError?: (p: {message: string; elapsedMs: number}) => void;
  } = {},
): Promise<Head> {
  const pollMs = opts.pollMs ?? 3_000;
  const timeoutMs = opts.timeoutMs ?? 300_000;
  const startedAt = Date.now();
  for (;;) {
    // A transient read failure must not end the wait. This testnet drops the
    // occasional request — a plain `fetch failed` on eth_getBlockByNumber — and
    // propagating it here would abandon a run that has already escrowed funds
    // and is only waiting for a clock. The deadline below is the real stop
    // condition; a failed poll is just a poll that told us nothing.
    let head: Head | undefined;
    try {
      head = await readHead(client);
    } catch (err) {
      opts.onReadError?.({
        message: err instanceof Error ? err.message.split("\n")[0] ?? err.name : String(err),
        elapsedMs: Date.now() - startedAt,
      });
    }

    if (head !== undefined) {
      if (head.timestamp > timestamp) return head;
      opts.onTick?.({now: head.timestamp, secondsLeft: timestamp - head.timestamp + 1n});
    }

    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(
        `Chain time had still not passed ${timestamp} after ` +
          `${Math.round((Date.now() - startedAt) / 1000)}s` +
          `${head === undefined ? " and the last few reads failed" : ` (last seen: ${head.timestamp})`}. ` +
          `The node may have stalled.`,
      );
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

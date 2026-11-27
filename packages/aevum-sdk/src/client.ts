import {
  createPublicClient,
  createWalletClient,
  http,
  type Account,
  type Chain,
  type Hash,
  type HttpTransport,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {AEVUM_RPC_URL, aevumTestnet} from "./chain.js";

export type AevumPublicClient = ReturnType<typeof createAevumPublicClient>;
export type AevumWalletClient = ReturnType<typeof createAevumWalletClient>;

/**
 * Aevum has no public WebSocket endpoint, so everything polls. 2s is a
 * reasonable floor: fast enough that the UI feels live, slow enough that we
 * don't get rate-limited during a demo.
 */
export const DEFAULT_POLLING_INTERVAL = 2_000;

// Return types are annotated rather than inferred: viem's inferred client types
// cannot be named across a pnpm symlink during declaration emit (TS2742).
export function createAevumPublicClient(
  rpcUrl: string = AEVUM_RPC_URL,
  opts: {batch?: boolean} = {},
): PublicClient<HttpTransport, Chain> {
  return createPublicClient({
    chain: aevumTestnet,
    // `retryCount` matters: a public testnet RPC will drop the occasional
    // request, and an unretried read shows up as a blank number in the UI.
    //
    // JSON-RPC batching is on by default because Aevum's RPC supports it and
    // showed no rate limiting even at 60 concurrent requests. A hold list that
    // reads ten `getHold`s becomes one HTTP round trip instead of ten. Pass
    // `{batch: false}` if you are behind a proxy that mangles batch arrays.
    transport: http(rpcUrl, {
      retryCount: 3,
      retryDelay: 500,
      timeout: 20_000,
      batch: opts.batch === false ? false : {wait: 16},
    }),
    pollingInterval: DEFAULT_POLLING_INTERVAL,
  });
}

export function createAevumWalletClient(
  privateKey: `0x${string}`,
  rpcUrl: string = AEVUM_RPC_URL,
): WalletClient<HttpTransport, Chain, Account> {
  const account: Account = privateKeyToAccount(privateKey);
  return createWalletClient({
    account,
    chain: aevumTestnet,
    transport: http(rpcUrl, {retryCount: 3, retryDelay: 500, timeout: 20_000}),
  });
}

export type ReceiptProgress =
  | {state: "polling"; attempt: number; elapsedMs: number}
  | {state: "mined"; receipt: TransactionReceipt};

/**
 * Wait for a receipt without giving up at the first timeout.
 *
 * Why this exists: on a CDK/validium chain a receipt can lag well past viem's
 * default window, and `waitForTransactionReceipt` throwing is not the same
 * thing as the transaction having failed. Treating a timeout as a failure is
 * how demos end up showing "error" on a transaction that actually succeeded.
 * Here we keep polling until a real deadline, then surface a timeout that is
 * explicitly labelled as "unknown", not "failed".
 */
export async function waitForReceiptResilient(
  client: PublicClient,
  hash: Hash,
  opts: {
    confirmations?: number;
    timeoutMs?: number;
    pollMs?: number;
    onProgress?: (p: ReceiptProgress) => void;
  } = {},
): Promise<TransactionReceipt> {
  const {confirmations = 1, timeoutMs = 180_000, pollMs = 2_000, onProgress} = opts;
  const startedAt = Date.now();
  let attempt = 0;

  while (Date.now() - startedAt < timeoutMs) {
    attempt += 1;
    try {
      const receipt = await client.waitForTransactionReceipt({
        hash,
        confirmations,
        timeout: Math.min(pollMs * 10, timeoutMs),
        pollingInterval: pollMs,
      });
      onProgress?.({state: "mined", receipt});
      return receipt;
    } catch (err) {
      // Only a *timeout* is retryable. A replaced/reverted transaction is a
      // real answer and must propagate immediately.
      const name = (err as {name?: string})?.name ?? "";
      if (!name.includes("WaitForTransactionReceiptTimeout")) throw err;
      onProgress?.({state: "polling", attempt, elapsedMs: Date.now() - startedAt});
    }
  }

  throw new ReceiptTimeoutError(hash, timeoutMs);
}

/**
 * Distinct from a revert: we do not know the outcome yet. UIs should render
 * this as "still pending — check the explorer", never as "payment failed".
 */
export class ReceiptTimeoutError extends Error {
  readonly hash: Hash;
  readonly timeoutMs: number;
  constructor(hash: Hash, timeoutMs: number) {
    super(
      `Transaction ${hash} was still not mined after ${Math.round(timeoutMs / 1000)}s. ` +
        `It may still confirm — check the explorer before retrying.`,
    );
    this.name = "ReceiptTimeoutError";
    this.hash = hash;
    this.timeoutMs = timeoutMs;
  }
}

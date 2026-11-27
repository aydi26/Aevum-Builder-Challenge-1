import {AEVUM_CHAIN_ID, AEVUM_RPC_URL, TUSD8} from "@aevum/sdk";

import {env, inspectEnv} from "@/lib/env";

/**
 * GET /api/health — one request that answers "is this deploy pointed at the
 * right chain, and is the chain answering?"
 *
 * It is deliberately more than a liveness ping. The most expensive mistake
 * available on this chain is tUSD8's decimals — it has **6, not 18**, so
 * `parseEther("1")` is one million tUSD8 — and a README can only *claim* the
 * right number, whereas this endpoint proves it against the live contract on
 * every call. Same for chain id 44005. One `curl` is enough for a reviewer —
 * and for CI, which smoke-tests this URL with `curl --fail` after each deploy.
 */

// The whole point is a fresh probe of the chain, so nothing here may be
// prerendered at build time or cached between requests.
export const dynamic = "force-dynamic";

// Belt and braces alongside `force-dynamic`: zero seconds of ISR, so a stale
// "ok" can never outlive an RPC that has started failing.
export const revalidate = 0;

// Node runtime, not Edge: this route reads non-public process.env (deployment
// metadata) and keeps the same fetch/AbortSignal semantics as the rest of the
// server code, which Edge's trimmed runtime does not guarantee.
export const runtime = "nodejs";

/**
 * Aevum publishes no WebSocket endpoint, so every chain read is an HTTPS
 * round trip — and an unbounded `fetch` to a wedged RPC would sit there until
 * the serverless function hits its own wall-clock limit and returns a platform
 * error page instead of a diagnosis. Block time is ~1s, so 2.5s is generous
 * for a single `eth_chainId`.
 */
const RPC_TIMEOUT_MS = 2500;

/** `decimals()` — the function selector, so no ABI encoder is needed here. */
const DECIMALS_SELECTOR = "0x313ce567";

const rpcUrl = env.rpcUrl ?? AEVUM_RPC_URL;
const tusd8Address = env.tusd8Address ?? TUSD8.address;

type RpcResult = {ok: true; value: string} | {ok: false; error: string};

async function rpcCall(method: string, params: readonly unknown[]): Promise<RpcResult> {
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: {"content-type": "application/json"},
      body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params}),
      cache: "no-store",
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });

    if (!response.ok) {
      return {ok: false, error: `RPC returned HTTP ${response.status} ${response.statusText}`};
    }

    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) {
      return {ok: false, error: "RPC returned a non-object body"};
    }

    const {result, error} = body as {result?: unknown; error?: {message?: unknown}};
    if (error) {
      const message = typeof error.message === "string" ? error.message : "unknown JSON-RPC error";
      return {ok: false, error: `${method} failed: ${message}`};
    }
    if (typeof result !== "string") {
      return {ok: false, error: `${method} returned no hex result`};
    }
    return {ok: true, value: result};
  } catch (thrown) {
    return {ok: false, error: describeFetchFailure(thrown)};
  }
}

/**
 * Turn a fetch rejection into a sentence. Raw hex and raw stack traces never
 * reach a user in this codebase, and a health endpoint is no exception.
 */
function describeFetchFailure(thrown: unknown): string {
  if (!(thrown instanceof Error)) return String(thrown);

  // `AbortSignal.timeout` rejects with a DOMException named "TimeoutError".
  if (thrown.name === "TimeoutError") return `no response within ${RPC_TIMEOUT_MS}ms`;

  // Node's fetch reports every network problem as a bare "fetch failed"
  // TypeError and hides the part worth reading — ENOTFOUND, ECONNREFUSED, a
  // certificate error — in `cause`. Unwrap it.
  const {cause} = thrown;
  if (cause instanceof Error) {
    const code = (cause as {code?: unknown}).code;
    return typeof code === "string" ? `${cause.message} (${code})` : cause.message;
  }

  return `${thrown.name}: ${thrown.message}`;
}

/** Hex quantity or 32-byte word -> number, or `null` if it is not parseable. */
function hexToNumber(hex: string): number | null {
  try {
    const value = BigInt(hex);
    return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
  } catch {
    return null;
  }
}

export async function GET(): Promise<Response> {
  const startedAt = Date.now();

  const [chainIdResult, decimalsResult] = await Promise.all([
    rpcCall("eth_chainId", []),
    rpcCall("eth_call", [{to: tusd8Address, data: DECIMALS_SELECTOR}, "latest"]),
  ]);

  const rpcLatencyMs = Date.now() - startedAt;

  const reportedChainId = chainIdResult.ok ? hexToNumber(chainIdResult.value) : null;
  const tokenDecimals = decimalsResult.ok ? hexToNumber(decimalsResult.value) : null;

  const rpcReachable = chainIdResult.ok;
  const rpcError = chainIdResult.ok
    ? decimalsResult.ok
      ? null
      : decimalsResult.error
    : chainIdResult.error;

  const chainIdMatches = reportedChainId === AEVUM_CHAIN_ID;
  const decimalsMatch = tokenDecimals === TUSD8.decimals;

  const {problems, warnings} = inspectEnv();

  /**
   * `failures` are the things that make this deploy wrong, not merely
   * incomplete. They drive the HTTP 503 that makes `curl --fail` fail a
   * deploy in CI. `warnings` are survivable gaps — most importantly a vault
   * that has not been deployed yet, which is the expected state today and
   * must not block anything.
   */
  const failures: string[] = [];
  if (!rpcReachable) failures.push(`RPC ${rpcUrl} is unreachable: ${rpcError ?? "unknown error"}`);
  if (rpcReachable && !chainIdMatches) {
    failures.push(`RPC reports chain id ${reportedChainId ?? "?"}, expected ${AEVUM_CHAIN_ID}`);
  }
  if (rpcReachable && !decimalsMatch) {
    failures.push(
      `tUSD8 at ${tusd8Address} reports ${tokenDecimals ?? "?"} decimals, expected ${TUSD8.decimals}`,
    );
  }
  for (const problem of problems) {
    failures.push(`${problem.name} is misconfigured`);
  }

  const softWarnings = [...warnings];
  if (!env.vaultAddress) {
    softWarnings.push("PreAuthVault address is not configured yet — authorize/capture is unavailable");
  }

  const healthy = failures.length === 0;
  const body = {
    // Two values by design. The HTTP status tells you whether a `degraded`
    // deploy is still usable (200) or broken (503); `failures` says why.
    status: healthy && softWarnings.length === 0 ? "ok" : "degraded",
    checkedAt: new Date().toISOString(),
    failures,
    warnings: softWarnings,
    deployment: {
      commit: process.env.APP_COMMIT_SHA ?? "unknown",
      builtAt: process.env.APP_BUILT_AT ?? "unknown",
      environment: process.env.VERCEL_TARGET_ENV ?? process.env.VERCEL_ENV ?? "local",
      region: process.env.VERCEL_REGION ?? null,
      deploymentId: process.env.VERCEL_DEPLOYMENT_ID ?? null,
    },
    chain: {
      expectedChainId: AEVUM_CHAIN_ID,
      reportedChainId,
      chainIdMatches,
      rpcUrl,
      rpcReachable,
      rpcLatencyMs,
      rpcError,
    },
    contracts: {
      tusd8: {
        address: tusd8Address,
        expectedDecimals: TUSD8.decimals,
        tokenDecimals,
        decimalsMatch,
      },
      // `null`, not a zero address: "not deployed yet" is a different fact
      // from "deployed at 0x000…0", and the difference matters to the UI.
      preAuthVault: env.vaultAddress,
    },
  } as const;

  // `Response.json` rather than `NextResponse.json`: this route needs nothing
  // from the Next helper, and the Web-standard type keeps it portable.
  return Response.json(body, {
    status: healthy ? 200 : 503,
    headers: {"cache-control": "no-store, max-age=0, must-revalidate"},
  });
}

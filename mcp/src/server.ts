import {
  AEVUM_CHAIN_ID,
  TUSD8,
  assertValidExpiry,
  encodeAuthorize,
  encodeCapture,
  encodeGrantMandate,
  encodeRevokeMandate,
  encodeVoid,
  erc20Abi,
  explorer,
  formatExpiry,
  formatTusd8,
  type FiduciaCall,
} from "@aevum/sdk";
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import type {CallToolResult} from "@modelcontextprotocol/sdk/types.js";
import {numberToHex, type Address, type Hex} from "viem";
import {z} from "zod";
import {
  AMOUNT_RULE,
  addressSchema,
  amountSchema,
  holdIdSchema,
  parseAddress,
  parseBaseUnits,
  parseHoldId,
  parsePositiveBaseUnits,
  parseRawTransaction,
  parseUnixSeconds,
  rawTxSchema,
  unixSecondsSchema,
} from "./amounts.js";
import {FiduciaPlainError, jsonText, money, toPlainMessage} from "./format.js";
import {PRIVATE_KEY_ENV, type SigningGate} from "./signing.js";
import {
  estimateCallGas,
  listHolds,
  nowSecondsFromClock,
  quoteCapture,
  readFeeHints,
  readHealth,
  readHoldView,
  readMandateView,
  readSolvencyView,
  readStatsView,
  sameAddress,
  type VaultContext,
} from "./vault.js";

/**
 * The Fiducia MCP server.
 *
 * Read-only by default, unsigned by default, and it never throws out of a tool
 * boundary. Those three properties are the whole design:
 *
 *  - **Read-only by default.** Seven of the fourteen tools are plain
 *    `eth_call`s that need no key and no gas, and five more only build
 *    calldata. Exposing a payment contract to a model is only safe if the
 *    default surface cannot move money.
 *  - **Unsigned by default.** `fiducia_build_*` returns an unsigned EIP-1559
 *    transaction for the caller's own wallet. Autonomous signing exists, is
 *    opt-in through `FIDUCIA_PRIVATE_KEY`, and is pinned to chain 44005 — see
 *    `signing.ts`.
 *  - **`isError`, never a throw.** A calling agent has to be able to tell
 *    failure from success without parsing prose, so every handler is wrapped
 *    and every failure comes back as `{isError: true}` with one
 *    plain-language sentence from `humanizeTxError` / `describeFiduciaRevert`.
 *
 * Nothing in here writes to stdout: stdout is the JSON-RPC channel and a stray
 * `console.log` corrupts the session. Diagnostics go to stderr.
 */

export const SERVER_NAME = "aevum-fiducia";
export const SERVER_VERSION = "0.1.0";

/**
 * Server-level instructions. The first thing a calling model reads, so it
 * leads with "run fiducia_health", states the 6-decimal rule with its worked
 * example, and says out loud that this is a testnet.
 */
export const SERVER_INSTRUCTIONS = `Fiducia is an escrowed payment hold for the tUSD8 stablecoin on the Aevum testnet (chain ${AEVUM_CHAIN_ID}, the official testnet of QDay.io). A payer authorizes a hold under a mandatory expiry, the merchant captures part or all of it, and everything un-captured returns to the payer on void, on the capture that closes the hold, or on reclaim after expiry. A merchant can delegate capture to an agent under an on-chain mandate bounded by a per-capture cap, a cumulative cap, a hard expiry and instant revocation.

Start with fiducia_health. It proves which chain, vault and token this server is talking to, confirms the token really reports 6 decimals, and tells you whether autonomous signing is on or off — that is your own authority, so read it rather than assume it.

Amounts are integer strings in tUSD8 base units, because tUSD8 has 6 decimals: 1 tUSD8 == "1000000", 200.00 tUSD8 == "200000000", 0.01 tUSD8 == "10000". Pass digits in a quoted string — never a float, never a bare JSON number, and never an 18-decimal value, which overstates by 10^12 and is the most common error on this chain. Gas is paid in tQDAY, a separate balance from tUSD8.

Call fiducia_quote_capture before you build a capture. It simulates capture(id, amount) with eth_call and, when the vault would refuse, returns the decoded custom-error name with a plain-language sentence explaining it — so you discover why an action is refused without spending gas. The vault checks authority before amount, so the first rule it names is the real one.

fiducia_build_* tools return unsigned transactions for your own wallet to sign; broadcast the signed bytes with fiducia_submit. Nothing is signed or sent unless autonomous signing is explicitly switched on.

This is a testnet only. tUSD8 is a test token with no value, nothing here is deployed to any mainnet, and nothing has been audited.`;

export type FiduciaServerDeps = VaultContext & {
  signing: SigningGate;
  /** How the vault address was resolved. Echoed by fiducia_health. */
  vaultSource?: string;
};

/* ───────────────────────── tool boundary plumbing ───────────────────────── */

function ok(payload: unknown, scrub: SigningGate["scrub"]): CallToolResult {
  return {content: [{type: "text", text: scrub(jsonText(payload))}]};
}

function fail(err: unknown, scrub: SigningGate["scrub"]): CallToolResult {
  return {isError: true, content: [{type: "text", text: scrub(toPlainMessage(err))}]};
}

/**
 * Wrap a handler so nothing ever escapes the tool boundary.
 *
 * `isError: true` is the load-bearing part: without it a calling agent cannot
 * distinguish a failure from a successful call that happens to describe one,
 * and has to guess from the prose.
 */
function guard<A>(
  scrub: SigningGate["scrub"],
  handler: (args: A) => Promise<unknown>,
): (args: A) => Promise<CallToolResult> {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return ok(await handler(args), scrub);
    } catch (err) {
      return fail(err, scrub);
    }
  };
}

/* ────────────────────────────── the server ────────────────────────────── */

export function createFiduciaServer(deps: FiduciaServerDeps): McpServer {
  const ctx: VaultContext = {
    client: deps.client,
    vault: deps.vault,
    explorerUrl: deps.explorerUrl,
    rpcUrl: deps.rpcUrl,
  };
  const {signing} = deps;
  const scrub = signing.scrub;

  const server = new McpServer(
    {name: SERVER_NAME, version: SERVER_VERSION},
    {instructions: SERVER_INSTRUCTIONS},
  );

  const readOnly = {readOnlyHint: true, destructiveHint: false, openWorldHint: true} as const;
  const mutating = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  } as const;

  /* ───────────────────────────── health ───────────────────────────── */

  server.registerTool(
    "fiducia_health",
    {
      title: "Fiducia health check",
      description:
        "Start here. Proves what this server is actually talking to: the live chain id (must " +
        `be ${AEVUM_CHAIN_ID}), the head block, the vault address and whether it has code, the ` +
        "escrowed token and whether it really reports 6 decimals, the vault's maximum hold " +
        "duration, how many holds exist, and whether the vault is solvent. Also echoes this " +
        "server's signing status, so you can read your own authority instead of guessing. " +
        "Read-only: no key, no gas, no signature.",
      annotations: readOnly,
    },
    guard<unknown>(scrub, async () => {
      const report = await readHealth(ctx);
      // Apply the chain-id guard here too, so a wrong-chain RPC disables the
      // signer on the first tool an agent calls rather than at first signature.
      signing.observeChainId(report.chainId);
      return {
        ok: report.chainIdMatches && report.vaultHasCode && report.token.decimalsAsDocumented,
        ...report,
        vaultSource: deps.vaultSource ?? "injected",
        signing: signing.status().detail,
        amountRule: AMOUNT_RULE,
        network: "Aevum testnet (QDay.io). Test tokens only, no value, nothing audited.",
        summary: buildHealthSummary(report),
      };
    }),
  );

  /* ──────────────────────────── single hold ──────────────────────────── */

  server.registerTool(
    "fiducia_hold",
    {
      title: "Read one hold",
      description:
        "The full record for one hold id: payer, merchant, state, amount authorized, amount " +
        "captured, what is still capturable, expiry, and whether it has passed. Every amount " +
        "is given both as integer base units and as a human tUSD8 label. States are " +
        "0 None (never opened), 1 Active (the only mutable state), 2 Captured, 3 Voided, " +
        "4 Reclaimed; 2, 3 and 4 are terminal. An id that was never opened comes back as " +
        "state 0 rather than an error. Read-only.",
      inputSchema: {id: holdIdSchema},
      annotations: readOnly,
    },
    guard<{id: string | number}>(scrub, async (args) =>
      readHoldView(ctx, parseHoldId(args.id)),
    ),
  );

  /* ──────────────────────────── hold list ──────────────────────────── */

  server.registerTool(
    "fiducia_holds",
    {
      title: "List holds by payer or merchant",
      description:
        "Every hold on the vault, optionally filtered by payer, by merchant, or both. The " +
        "vault keeps no index by address, so this walks hold ids and filters client-side — " +
        "fine for a testnet vault, and the response says exactly which id range it covered " +
        "and how to page. Use `fromId` and `limit` for a large vault, or index " +
        "HoldAuthorized logs instead. Read-only.",
      inputSchema: {
        payer: addressSchema.optional().describe("Only holds escrowed by this address."),
        merchant: addressSchema
          .optional()
          .describe("Only holds this address may capture. Omit both filters to list everything."),
        fromId: holdIdSchema.optional().describe("First id to scan. Defaults to 1."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Maximum holds to return. Defaults to 50."),
      },
      annotations: readOnly,
    },
    guard<{payer?: string; merchant?: string; fromId?: string | number; limit?: number}>(
      scrub,
      async (args) =>
        listHolds(ctx, {
          ...(args.payer === undefined ? {} : {payer: parseAddress(args.payer, "payer")}),
          ...(args.merchant === undefined
            ? {}
            : {merchant: parseAddress(args.merchant, "merchant")}),
          ...(args.fromId === undefined ? {} : {fromId: parseHoldId(args.fromId, "fromId")}),
          limit: args.limit ?? 50,
        }),
    ),
  );

  /* ───────────────────────────── mandate ───────────────────────────── */

  server.registerTool(
    "fiducia_mandate",
    {
      title: "Read an agent mandate",
      description:
        "A merchant's scoped delegation of capture authority to an agent: per-capture cap, " +
        "cumulative cap, how much has been spent, the hard expiry, whether it was revoked, " +
        "and the live headroom — what the agent may capture in one call right now. " +
        "Headroom is zero if the mandate was revoked, has expired, or the cumulative cap is " +
        "spent. A mandate with expiry 0 was never granted. A mandated agent can only move " +
        "money from a hold its merchant already owns to that merchant: it cannot choose a " +
        "destination, open a hold, void one, close one, or touch another merchant's holds, so " +
        "the blast radius of a leaked agent key is exactly totalCap - spent. Read-only.",
      inputSchema: {
        merchant: addressSchema.describe("The merchant that granted the mandate."),
        agent: addressSchema.describe("The agent the mandate was granted to."),
      },
      annotations: readOnly,
    },
    guard<{merchant: string; agent: string}>(scrub, async (args) =>
      readMandateView(
        ctx,
        parseAddress(args.merchant, "merchant"),
        parseAddress(args.agent, "agent"),
      ),
    ),
  );

  /* ────────────────────────── stats, solvency ────────────────────────── */

  server.registerTool(
    "fiducia_stats",
    {
      title: "Vault activity counters",
      description:
        "The vault's own activity counters, so on-chain activity can be verified rather than " +
        "claimed: holds opened / captured / voided / reclaimed, and the cumulative amounts " +
        "authorized, captured, returned to payers, and captured by mandated agents. No log " +
        "indexing needed. Also echoes this server's signing status. Read-only.",
      annotations: readOnly,
    },
    guard<unknown>(scrub, async () => ({
      ...(await readStatsView(ctx)),
      signing: signing.status().detail,
    })),
  );

  server.registerTool(
    "fiducia_solvency",
    {
      title: "Vault solvency",
      description:
        "The vault's tUSD8 balance against what it owes across every Active hold. `healthy` " +
        "is balance >= owed and must be true in every block — it is asserted as an invariant " +
        "in the contract's test suite, and this is how you check it live. Read-only.",
      annotations: readOnly,
    },
    guard<unknown>(scrub, async () => readSolvencyView(ctx)),
  );

  /* ───────────────────────── capture simulation ───────────────────────── */

  server.registerTool(
    "fiducia_quote_capture",
    {
      title: "Simulate a capture before spending gas",
      description:
        "Simulates capture(id, amount) with eth_call and tells you what would happen — " +
        "without a signature, without gas, and without changing anything. If the vault would " +
        "accept it, you get the amount paid, who it is paid to, what would stay held, and " +
        "whether the hold would close. If the vault would refuse, you get the decoded custom " +
        "error name (HoldNotActive, HoldExpired, NotAuthorizedToCapture, MandateIsRevoked, " +
        "MandateHasExpired, ExceedsPerCaptureCap, ExceedsTotalCap, CaptureExceedsRemaining, " +
        "...) together with one plain-language sentence explaining it. Call this before " +
        "fiducia_build_capture. Note the vault checks authority before amount, so an " +
        "unauthorized caller asking for too much is told it may not capture, not that the " +
        "amount was wrong. Read-only.",
      inputSchema: {
        id: holdIdSchema,
        amount: amountSchema,
        caller: addressSchema
          .optional()
          .describe(
            "Who would send the capture. Defaults to the hold's own merchant, i.e. 'would " +
              "the merchant's capture work'. Pass an agent address to test a mandate.",
          ),
      },
      annotations: readOnly,
    },
    guard<{id: string | number; amount: string; caller?: string}>(scrub, async (args) =>
      quoteCapture(ctx, {
        id: parseHoldId(args.id),
        amount: parseBaseUnits(args.amount),
        ...(args.caller === undefined ? {} : {caller: parseAddress(args.caller, "caller")}),
      }),
    ),
  );

  /* ──────────────────────── unsigned transactions ──────────────────────── */

  const fromSchema = addressSchema
    .optional()
    .describe(
      "The address that will sign and send this transaction. Gas is estimated as this " +
        "sender, because the vault's authority and allowance checks make the estimate " +
        "sender-dependent. Defaults to this server's signer address when autonomous signing " +
        "is on.",
    );
  const gasSchema = z
    .union([z.string().regex(/^(?:0|[1-9][0-9]*)$/), z.number().int().positive()])
    .optional()
    .describe(
      "Gas limit in units, to use instead of estimating. Pass this when the transaction " +
        "cannot be estimated yet — for example an authorize whose tUSD8 approval has not " +
        "landed.",
    );

  server.registerTool(
    "fiducia_build_authorize",
    {
      title: "Build an unsigned authorize",
      description:
        "Builds the unsigned EIP-1559 transaction that escrows tUSD8 and opens a hold in " +
        "favour of a merchant. Returns {to, data, value, chainId, gas} for your own wallet to " +
        "sign — nothing is signed or sent here. The payer must have approved the vault for " +
        "`amount` tUSD8 first, or the vault reverts SafeERC20FailedOperation; the response " +
        "reports the payer's measured balance and allowance so you can see whether that " +
        "approval is still needed. Expiry is mandatory, must be in the future and at most 30 " +
        "days out, and is validated here rather than on-chain. Amounts are integer base " +
        "units: 1 tUSD8 is \"1000000\".",
      inputSchema: {
        merchant: addressSchema.describe(
          "Who may capture. Cannot be the payer and cannot be the zero address.",
        ),
        amount: amountSchema,
        expiry: unixSecondsSchema,
        from: fromSchema,
        gas: gasSchema,
      },
      annotations: readOnly,
    },
    guard<{merchant: string; amount: string; expiry: string | number; from?: string; gas?: string | number}>(
      scrub,
      async (args) => {
        const merchant = parseAddress(args.merchant, "merchant");
        const amount = parsePositiveBaseUnits(args.amount);
        const expiry = parseUnixSeconds(args.expiry);
        assertValidExpiry(expiry, nowSecondsFromClock());
        const from = resolveFrom(args.from, signing);
        if (sameAddress(from, merchant)) {
          throw new FiduciaPlainError(
            "The payer and the merchant cannot be the same address — the vault reverts " +
              "MerchantIsPayer. Open the hold in favour of someone else.",
          );
        }
        const call = encodeAuthorize(ctx.vault, {merchant, amount, expiry});
        const [built, preflight] = await Promise.all([
          buildTransaction(ctx, signing, call, from, args.gas),
          readAuthorizePreflight(ctx, from, amount),
        ]);
        return {
          ...built,
          action: `authorize(${merchant}, ${amount}, ${expiry})`,
          summary:
            `Escrows ${formatTusd8(amount)} ${TUSD8.symbol} from ${from} into the vault in ` +
            `favour of ${merchant}, expiring ${formatExpiry(expiry)}. The hold id is returned ` +
            `by the transaction and emitted as HoldAuthorized — read it from the receipt ` +
            `rather than guessing from nextHoldId().`,
          preflight,
        };
      },
    ),
  );

  server.registerTool(
    "fiducia_build_capture",
    {
      title: "Build an unsigned capture",
      description:
        "Builds the unsigned EIP-1559 transaction that pays `amount` from a hold to its " +
        "merchant. Returns {to, data, value, chainId, gas} for your own wallet to sign — " +
        "nothing is signed or sent here. Callable by the merchant, or by an agent inside its " +
        "mandate. The hold stays Active while a remainder exists and closes as Captured when " +
        "a capture exhausts it, so an agent that must settle in full captures exactly " +
        "`remaining`. Run fiducia_quote_capture first: it names the rule that would refuse this " +
        "before you spend gas.",
      inputSchema: {id: holdIdSchema, amount: amountSchema, from: fromSchema, gas: gasSchema},
      annotations: readOnly,
    },
    guard<{id: string | number; amount: string; from?: string; gas?: string | number}>(
      scrub,
      async (args) => {
        const id = parseHoldId(args.id);
        const amount = parsePositiveBaseUnits(args.amount);
        const from = resolveFrom(args.from, signing);
        const call = encodeCapture(ctx.vault, {id, amount});
        return {
          ...(await buildTransaction(ctx, signing, call, from, args.gas)),
          action: `capture(${id}, ${amount})`,
          summary:
            `Captures ${formatTusd8(amount)} ${TUSD8.symbol} from hold #${id}, sent as ${from}. ` +
            `Quote it with fiducia_quote_capture first if you have not already.`,
        };
      },
    ),
  );

  server.registerTool(
    "fiducia_build_void",
    {
      title: "Build an unsigned void",
      description:
        "Builds the unsigned EIP-1559 transaction that returns a hold's whole remainder to " +
        "the payer and closes it. Returns {to, data, value, chainId, gas} for your own wallet " +
        "to sign — nothing is signed or sent here. Merchant only, and allowed both before and " +
        "after expiry because the destination is the payer either way. A mandated agent " +
        "cannot void. After expiry anyone can return the funds with reclaim instead.",
      inputSchema: {id: holdIdSchema, from: fromSchema, gas: gasSchema},
      annotations: readOnly,
    },
    guard<{id: string | number; from?: string; gas?: string | number}>(scrub, async (args) => {
      const id = parseHoldId(args.id);
      const from = resolveFrom(args.from, signing);
      const call = encodeVoid(ctx.vault, {id});
      return {
        ...(await buildTransaction(ctx, signing, call, from, args.gas)),
        action: `void(${id})`,
        summary:
          `Returns everything un-captured on hold #${id} to its payer and closes the hold as ` +
          `Voided, sent as ${from}. Merchant only.`,
      };
    }),
  );

  server.registerTool(
    "fiducia_build_grant_mandate",
    {
      title: "Build an unsigned grantMandate",
      description:
        "Builds the unsigned EIP-1559 transaction that lets an agent capture on the caller's " +
        "holds within hard on-chain caps: a per-capture cap, a cumulative lifetime cap and a " +
        "mandatory expiry, with instant revocation available at any time. Returns " +
        "{to, data, value, chainId, gas} for your own wallet to sign — nothing is signed or " +
        "sent here. Both caps must be above zero and perCaptureCap must not exceed totalCap, " +
        "or the vault reverts InvalidMandateCaps. Re-granting overwrites the mandate and " +
        "resets `spent` to zero, so raising a cap also refills the budget. Caps are integer " +
        "base units: 1 tUSD8 is \"1000000\".",
      inputSchema: {
        agent: addressSchema.describe("The agent key that will capture. Cannot be the merchant."),
        perCaptureCap: amountSchema.describe(`Maximum size of any single capture. ${AMOUNT_RULE}`),
        totalCap: amountSchema.describe(
          `Cumulative ceiling for the mandate's whole lifetime. ${AMOUNT_RULE}`,
        ),
        expiry: unixSecondsSchema,
        from: fromSchema,
        gas: gasSchema,
      },
      annotations: readOnly,
    },
    guard<{
      agent: string;
      perCaptureCap: string;
      totalCap: string;
      expiry: string | number;
      from?: string;
      gas?: string | number;
    }>(scrub, async (args) => {
      const agent = parseAddress(args.agent, "agent");
      const perCaptureCap = parsePositiveBaseUnits(args.perCaptureCap, "perCaptureCap");
      const totalCap = parsePositiveBaseUnits(args.totalCap, "totalCap");
      if (perCaptureCap > totalCap) {
        throw new FiduciaPlainError(
          `A per-capture cap of ${formatTusd8(perCaptureCap)} ${TUSD8.symbol} is larger than ` +
            `the ${formatTusd8(totalCap)} lifetime cap, which the vault rejects with ` +
            `InvalidMandateCaps. Lower perCaptureCap, or raise totalCap.`,
        );
      }
      const expiry = parseUnixSeconds(args.expiry);
      assertValidExpiry(expiry, nowSecondsFromClock());
      const from = resolveFrom(args.from, signing);
      if (sameAddress(from, agent)) {
        throw new FiduciaPlainError(
          "A merchant cannot mandate its own address — the vault reverts AgentIsMerchant. " +
            "A mandate delegates capture to a separate agent key, which is the point of it.",
        );
      }
      const call = encodeGrantMandate(ctx.vault, {agent, perCaptureCap, totalCap, expiry});
      return {
        ...(await buildTransaction(ctx, signing, call, from, args.gas)),
        action: `grantMandate(${agent}, ${perCaptureCap}, ${totalCap}, ${expiry})`,
        summary:
          `Lets ${agent} capture at most ${formatTusd8(perCaptureCap)} ${TUSD8.symbol} per call ` +
          `and ${formatTusd8(totalCap)} in total on ${from}'s holds, until ` +
          `${formatExpiry(expiry)}. Revoke it at any time with fiducia_build_revoke_mandate — ` +
          `revocation is immediate, unconditional and needs no agent cooperation.`,
      };
    }),
  );

  server.registerTool(
    "fiducia_build_revoke_mandate",
    {
      title: "Build an unsigned revokeMandate",
      description:
        "Builds the unsigned EIP-1559 transaction that kills an agent's capture authority. " +
        "Returns {to, data, value, chainId, gas} for your own wallet to sign — nothing is " +
        "signed or sent here. Revocation is immediate, effective in the same block, " +
        "unconditional and needs no cooperation from the agent. It reverts NoMandate rather " +
        "than silently doing nothing when there was no mandate, and MandateIsRevoked if it " +
        "was already revoked, so a revocation can never quietly fail.",
      inputSchema: {
        agent: addressSchema.describe("The agent whose mandate should stop working now."),
        from: fromSchema,
        gas: gasSchema,
      },
      annotations: readOnly,
    },
    guard<{agent: string; from?: string; gas?: string | number}>(scrub, async (args) => {
      const agent = parseAddress(args.agent, "agent");
      const from = resolveFrom(args.from, signing);
      const call = encodeRevokeMandate(ctx.vault, {agent});
      return {
        ...(await buildTransaction(ctx, signing, call, from, args.gas)),
        action: `revokeMandate(${agent})`,
        summary:
          `Revokes ${agent}'s mandate from ${from}, immediately and permanently. Its headroom ` +
          `becomes zero in the same block and any capture it attempts reverts ` +
          `MandateIsRevoked. A fresh grant is needed to let it work again.`,
      };
    }),
  );

  /* ──────────────────────────── broadcasting ──────────────────────────── */

  server.registerTool(
    "fiducia_submit",
    {
      title: "Broadcast a transaction you already signed",
      description:
        "Broadcasts an already-signed raw transaction with eth_sendRawTransaction and returns " +
        "its hash and explorer link. This server never sees your private key — you sign the " +
        "output of a fiducia_build_* tool with your own wallet and pass the signed bytes here. " +
        "A revert that the node can predict is reported as a plain-language reason instead of " +
        "a hash.",
      inputSchema: {
        signedRawTx: rawTxSchema.describe(
          "0x-prefixed hex of a signed transaction, the same bytes eth_sendRawTransaction takes.",
        ),
      },
      annotations: mutating,
    },
    guard<{signedRawTx: string}>(scrub, async (args) => {
      const serialized = parseRawTransaction(args.signedRawTx);
      let hash: Hex;
      try {
        hash = await ctx.client.sendRawTransaction({serializedTransaction: serialized});
      } catch (err) {
        throw new FiduciaPlainError(
          `${toPlainMessage(err)} Nothing was broadcast. Check that the hex is a complete, ` +
            `correctly signed transaction for chain ${AEVUM_CHAIN_ID}, that its nonce is the ` +
            `sender's next one, and that the sender holds tQDAY for gas.`,
        );
      }
      return {
        hash,
        explorer: explorer.tx(hash, ctx.explorerUrl),
        chainId: AEVUM_CHAIN_ID,
        signedBy: "your own wallet — this server holds no key for this path",
        nextStep:
          "Blocks are about 1 second. Poll eth_getTransactionReceipt, or open the explorer " +
          "link. A receipt that does not arrive immediately does not mean the transaction " +
          "failed — check the explorer before resending, so you do not pay twice.",
      };
    }),
  );

  server.registerTool(
    "fiducia_sign_and_submit",
    {
      title: "Sign and broadcast with this server's key (opt-in)",
      description:
        "Signs a transaction with this server's own key and broadcasts it. This is OFF unless " +
        `the operator set ${PRIVATE_KEY_ENV}; when it is off, this tool refuses and the ` +
        "fiducia_build_* tools remain the way to act. Check fiducia_health to see which mode you " +
        "are in. Even when on, three bounds apply: the transaction must be addressed to the " +
        "configured Fiducia vault, it must carry no native value, and the live chain id is " +
        "asserted to be " +
        `${AEVUM_CHAIN_ID} before the first signature — a mismatch disables signing for the ` +
        "rest of the process. Pass the `to` and `data` from a fiducia_build_* response.",
      inputSchema: {
        data: z
          .string()
          .regex(/^0x[0-9a-fA-F]{8,}$/, "`data` is the 0x-prefixed calldata from a build tool.")
          .describe("Calldata from a fiducia_build_* response."),
        to: addressSchema
          .optional()
          .describe("Must be the configured vault. Defaults to it, so it can be omitted."),
        gas: gasSchema,
      },
      annotations: mutating,
    },
    guard<{data: string; to?: string; gas?: string | number}>(scrub, async (args) => {
      const to = args.to === undefined ? ctx.vault : parseAddress(args.to, "to");
      const data = args.data.trim() as Hex;
      const gas = args.gas === undefined ? undefined : parseGasLimit(args.gas);
      const hash = await signing.send({to, data, ...(gas === undefined ? {} : {gas})});
      return {
        hash,
        explorer: explorer.tx(hash, ctx.explorerUrl),
        chainId: AEVUM_CHAIN_ID,
        signing: signing.status().detail,
        nextStep:
          "Blocks are about 1 second. Open the explorer link to verify the state change on " +
          "chain, then re-read the hold with fiducia_hold.",
      };
    }),
  );

  return server;
}

/* ───────────────────────────── build helpers ───────────────────────────── */

function resolveFrom(provided: string | undefined, signing: SigningGate): Address {
  if (provided !== undefined) return parseAddress(provided, "from");
  const signer = signing.status().address;
  if (signer !== undefined) return signer;
  throw new FiduciaPlainError(
    "`from` is required. Gas has to be estimated for the sender that will actually sign, " +
      "because the vault's authority and tUSD8 allowance checks make the estimate " +
      "sender-dependent. Pass the address of the wallet you will sign with — this server " +
      "does not need its key.",
  );
}

function parseGasLimit(value: string | number): bigint {
  if (typeof value === "number") return BigInt(Math.trunc(value));
  return BigInt(value.trim());
}

type BuiltTransaction = {
  transaction: {to: Address; data: Hex; value: Hex; chainId: number; gas: Hex};
  from: Address;
  gasEstimate: {units: string; source: string};
  fees: Awaited<ReturnType<typeof readFeeHints>>;
  signing: string;
  signed: false;
  nextStep: string;
};

/**
 * Turn a `{to, data}` from the SDK's encoders into an unsigned EIP-1559
 * transaction object.
 *
 * Quantities are hex strings so the object can be handed straight to viem,
 * ethers or a raw `eth_sendTransaction`; the decimal gas number is reported
 * alongside it, outside the transaction, so a human can sanity-check it.
 */
async function buildTransaction(
  ctx: VaultContext,
  signing: SigningGate,
  call: FiduciaCall,
  from: Address,
  gasOverride: string | number | undefined,
): Promise<BuiltTransaction> {
  let gas: bigint;
  let source: string;
  if (gasOverride !== undefined) {
    gas = parseGasLimit(gasOverride);
    source = "supplied by the caller; not estimated";
  } else {
    try {
      const estimated = await estimateCallGas(ctx, {from, to: call.to, data: call.data});
      // A 20% buffer: the estimate is taken against the current block, and a
      // capture that lands one block later can touch a different storage slot.
      gas = (estimated * 120n) / 100n;
      source = `eth_estimateGas as ${from}, plus a 20% buffer`;
    } catch (err) {
      throw new FiduciaPlainError(
        `${toPlainMessage(err)} Gas could not be estimated, so no transaction was built. ` +
          `If you expect the blocking condition to clear first — an approve that has not ` +
          `landed yet, for instance — pass an explicit \`gas\` limit to build the ` +
          `transaction anyway.`,
      );
    }
  }

  const fees = await readFeeHints(ctx);

  return {
    transaction: {
      to: call.to,
      data: call.data,
      value: "0x0",
      chainId: AEVUM_CHAIN_ID,
      gas: numberToHex(gas),
    },
    from,
    gasEstimate: {units: gas.toString(), source},
    fees,
    signing: signing.status().detail,
    signed: false,
    nextStep:
      `Nothing has been signed or sent. Sign this with the wallet that owns ${from} — gas is ` +
      `paid in tQDAY, a separate balance from tUSD8 — then broadcast the signed bytes with ` +
      `fiducia_submit.`,
  };
}

async function readAuthorizePreflight(
  ctx: VaultContext,
  payer: Address,
  amount: bigint,
): Promise<Record<string, unknown>> {
  const [balance, allowance] = await Promise.all([
    ctx.client.readContract({
      address: TUSD8.address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [payer],
    }),
    ctx.client.readContract({
      address: TUSD8.address,
      abi: erc20Abi,
      functionName: "allowance",
      args: [payer, ctx.vault],
    }),
  ]);
  const needsApproval = allowance < amount;
  const hasBalance = balance >= amount;
  return {
    payer,
    tusd8Balance: money(balance),
    allowanceToVault: money(allowance),
    approvalNeeded: needsApproval,
    sufficientBalance: hasBalance,
    note: buildPreflightNote(needsApproval, hasBalance, amount, allowance, balance, ctx.vault),
  };
}

function buildPreflightNote(
  needsApproval: boolean,
  hasBalance: boolean,
  amount: bigint,
  allowance: bigint,
  balance: bigint,
  vault: Address,
): string {
  const parts: string[] = [];
  if (!hasBalance) {
    parts.push(
      `The payer holds ${formatTusd8(balance)} ${TUSD8.symbol} but the hold needs ` +
        `${formatTusd8(amount)}, so transferFrom would fail.`,
    );
  }
  if (needsApproval) {
    parts.push(
      `The vault's tUSD8 allowance from this payer is ${formatTusd8(allowance)} ${TUSD8.symbol}, ` +
        `below the ${formatTusd8(amount)} this hold needs. Send an ERC-20 ` +
        `approve(${vault}, ${amount}) to ${TUSD8.address} first, or the vault reverts ` +
        `SafeERC20FailedOperation.`,
    );
  }
  if (parts.length === 0) {
    parts.push(
      `Balance and allowance are both sufficient: ${formatTusd8(balance)} ${TUSD8.symbol} held, ` +
        `${formatTusd8(allowance)} approved to the vault. Measured now; both can change before ` +
        `the transaction lands.`,
    );
  }
  parts.push("Gas is paid in tQDAY, which is a different balance from tUSD8.");
  return parts.join(" ");
}

function buildHealthSummary(report: Awaited<ReturnType<typeof readHealth>>): string {
  const problems: string[] = [];
  if (!report.chainIdMatches) {
    problems.push(
      `the RPC reports chain ${report.chainId}, not Aevum testnet ${report.chainIdExpected}`,
    );
  }
  if (!report.vaultHasCode) problems.push(`there is no contract code at ${report.vault}`);
  if (!report.token.decimalsAsDocumented) {
    problems.push(`the token reports ${report.token.decimals} decimals, not ${TUSD8.decimals}`);
  }
  if (!report.solvency.healthy) problems.push("the vault owes more than it holds");
  if (problems.length > 0) {
    return `Not healthy: ${problems.join("; ")}. Do not act on this vault until that is resolved.`;
  }
  return (
    `Healthy. Chain ${report.chainId} at block ${report.headBlock}, vault ${report.vault} ` +
    `escrowing ${report.token.symbol} with ${report.token.decimals} decimals, ` +
    `${report.holdsOpened} holds opened, holding ${report.solvency.balance.display} against ` +
    `${report.solvency.owed.display} owed. Amounts are integer base units — ` +
    `1 ${report.token.symbol} is "1000000".`
  );
}

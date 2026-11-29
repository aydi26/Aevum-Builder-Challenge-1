# `@aevum/mcp` — a Model Context Protocol server for Fiducia

Exposes the deployed **Fiducia** payment-hold contract (`PreAuthVault`) on the
**Aevum testnet** — the official testnet of [QDay.io](https://qday.io) — to any
MCP client. Read-only by default, unsigned by default, MIT licensed, stdio
transport.

Fiducia is the card-rail primitive stablecoins lack: a payer authorizes an
escrowed hold under a mandatory expiry, the merchant captures part or all of it,
and everything un-captured returns to the payer on void, on the capture that
closes the hold, or on reclaim after expiry. A merchant can delegate capture to
an agent under an on-chain mandate bounded by a per-capture cap, a cumulative
cap, a hard expiry and instant revocation.

As far as we can tell nobody had shipped an MCP server for this chain, so this
is the submission's ecosystem contribution: an agent can read the whole vault,
find out **why** an action would be refused before spending gas, and get back
an unsigned transaction to hand to its own wallet.

- Vault: [`0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369`](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369)
- Chain id `44005`, RPC `https://rpc-test.qday.info`, explorer `https://explorer-test.qday.info`
- Token: tUSD8 at [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/token/0x456569838f1d43009A91ebA4263147Afd7233483), **6 decimals**
- Testnet only. tUSD8 is a test token with no value, nothing is deployed to any mainnet, and nothing has been audited.

## Install and add it to a client

```bash
pnpm install
pnpm build:mcp          # builds @aevum/sdk, then this package
```

The repository ships an `.mcp.json` at its root with **no** `FIDUCIA_PRIVATE_KEY`,
so cloning the repo and running the two commands above gets you the read-only
tools immediately:

```json
{
  "mcpServers": {
    "aevum-fiducia": {
      "command": "node",
      "args": ["mcp/dist/index.js"],
      "env": {
        "FIDUCIA_RPC_URL": "https://rpc-test.qday.info"
      }
    }
  }
}
```

For a client configured outside this repository, use an absolute path:

```json
{
  "mcpServers": {
    "aevum-fiducia": {
      "command": "node",
      "args": ["/absolute/path/to/Aevum-Builder-Challenge-1/mcp/dist/index.js"]
    }
  }
}
```

Nothing else is required. The server needs no key, no account and no
configuration to answer every read: the vault was written so that each fact
worth knowing is a view, and views on Aevum are free and signature-less.

### Environment

| Variable | Default | What it does |
|---|---|---|
| `FIDUCIA_VAULT` | `contracts/deployments/44005.json`, else the deployment `@aevum/sdk` records | Which vault to read. `fiducia_health` reports which source won. |
| `FIDUCIA_RPC_URL` | `https://rpc-test.qday.info` | JSON-RPC endpoint. |
| `FIDUCIA_EXPLORER_URL` | `https://explorer-test.qday.info` | Base URL for the explorer links in every response. |
| `FIDUCIA_PRIVATE_KEY` | unset | **Opt-in** autonomous signing. See [Signing modes](#signing-modes). |

## Tools

Fourteen tools. Twelve of them change nothing and are marked
`readOnlyHint: true`; only the two that broadcast are not.

### Reading the vault — `eth_call` only, no key, no gas

| Tool | What you get |
|---|---|
| `fiducia_health` | **Start here.** Live chain id, head block, vault address and whether it has code, the escrowed token and whether it really reports 6 decimals, the 30-day maximum hold duration, how many holds exist, solvency, and this server's signing status. |
| `fiducia_hold` | One hold by id: payer, merchant, state, authorized, captured, still capturable, expiry, whether it has passed. |
| `fiducia_holds` | Holds filtered by payer, merchant, or both, with paging. |
| `fiducia_mandate` | A merchant→agent mandate: per-capture cap, cumulative cap, spent, expiry, revoked, and live headroom. |
| `fiducia_stats` | The vault's own activity counters, so activity is verifiable without indexing logs. |
| `fiducia_solvency` | tUSD8 balance against what the vault owes. `healthy` must be true in every block. |
| `fiducia_quote_capture` | **Simulates a capture and names the rule that would refuse it.** See below. |

### Building transactions — unsigned, for your own wallet

| Tool | Encodes |
|---|---|
| `fiducia_build_authorize` | `authorize(merchant, amount, expiry)` — plus the payer's measured tUSD8 balance and allowance, so you can see whether the ERC-20 approve is still needed. |
| `fiducia_build_capture` | `capture(id, amount)` |
| `fiducia_build_void` | `void(id)` |
| `fiducia_build_grant_mandate` | `grantMandate(agent, perCaptureCap, totalCap, expiry)` |
| `fiducia_build_revoke_mandate` | `revokeMandate(agent)` |

Each returns an unsigned EIP-1559 transaction — exactly
`{to, data, value, chainId, gas}` — alongside the sender it was estimated for,
measured fee hints, and the signing status. Gas is estimated with
`eth_estimateGas` **as the sender that will sign**, because the vault's
authority and allowance checks make the estimate sender-dependent; pass `from`,
or pass an explicit `gas` when the blocking condition has not cleared yet (an
approve that has not landed, say). The calldata is produced by `@aevum/sdk`'s
own encoders, and a test asserts the bytes match them — which, through the
SDK's ABI-drift test, pins them to the deployed contract.

### Broadcasting

| Tool | What it does |
|---|---|
| `fiducia_submit` | `eth_sendRawTransaction` for bytes **you** signed. Returns `{hash, explorer}`. This server never sees your key on this path. |
| `fiducia_sign_and_submit` | Signs with this server's own key and broadcasts. Refuses unless `FIDUCIA_PRIVATE_KEY` was set. |

### `fiducia_quote_capture` is the one worth knowing about

The vault has a 22-error revert matrix with a deliberate check order, and an
agent that cannot see it has to spend gas to discover that a hold already
closed, that a mandate was revoked, or that a cap is exhausted.
`fiducia_quote_capture` runs the call as `eth_call`, decodes the **custom error
name**, and turns it into the same plain-language sentence the frontend shows a
human — because both go through `describeFiduciaRevert` in `@aevum/sdk`.

Against the live vault, hold 7 is `Active` but its agent's mandate was revoked:

```json
{
  "allowed": false,
  "revert": {
    "name": "MandateIsRevoked",
    "args": ["0xd1E3Aa808bEf97d516f35e239f42a3be96648893",
             "0x737A743516260253E072d6708D3E0ab4834d677C"]
  },
  "reason": "The mandate for 0x737A…677C was revoked.",
  "hint": "Revocation is immediate and permanent. Grant a fresh mandate if the agent should work again.",
  "nextStep": "Nothing has been sent, and no gas was spent. Fix the cause above and quote again."
}
```

The response also carries the SDK's own client-side `canCapture` preview next to
the chain's answer, so a disagreement between the two is visible rather than
hidden. The contract is always the authority.

Note the check order, which matches `llms.txt`: `capture` validates
**authority before the remaining amount**, so an unauthorized caller asking for
more than the hold is told it may not capture, not that the amount was too
large. And `captureAndClose` is **merchant-only** — every non-merchant caller,
including a mandated agent, gets `AgentMayNotClose`. An agent that must settle a
hold in full calls `capture` with exactly `remaining(id)`, which closes the hold
without discarding anything.

## Amounts are integer strings in base units

tUSD8 has **6 decimals**, so:

| Human | Pass |
|---|---|
| 1 tUSD8 | `"1000000"` |
| 200.00 tUSD8 | `"200000000"` |
| 0.01 tUSD8 | `"10000"` |

Every amount argument is a quoted string of digits, validated against
`/^(?:0|[1-9][0-9]*)$/` in the tool's own JSON Schema so a client sees the rule
before it guesses. A float, an exponent, a bare JSON number and a leading zero
are all rejected with a message that states the rule and gives the example:

```
Amounts are integer strings in tUSD8 base units (6 decimals): 1 tUSD8 is "1000000",
200.00 tUSD8 is "200000000", 0.01 tUSD8 is "10000". Pass a quoted string of digits
only — no decimal point, no exponent, no bare number, and never an 18-decimal value
(parseEther overstates tUSD8 by 10^12).
```

Getting this wrong by 10^12 is the most common error on this chain, and a schema
is the cheapest place to stop it. Every amount in every response is reported
twice — as base units *and* as a human `"1.20 tUSD8"` label — so a client that
only ever sees one of the two still has a way to notice the mistake.

Hold ids and unix timestamps are not money, so they accept `1` or `"1"`.

## Signing modes

**Off, by default.** The build tools return unsigned transactions, and the
authority to move money stays with whoever holds the key. `fiducia_health` and
`fiducia_stats` both echo the mode, so an agent can read its own authority instead
of guessing:

```
"signing": "off (default): build tools return unsigned transactions"
```

**On, if you opt in.** Set `FIDUCIA_PRIVATE_KEY` to a funded Aevum **testnet** key
and `fiducia_sign_and_submit` starts working:

```
"signing": "on for 0x… (testnet only)"
```

Five controls apply when it is on, and they are the point of the design:

1. **The key leaves the environment.** It is read once and
   `delete process.env.FIDUCIA_PRIVATE_KEY` runs immediately, so nothing this
   process spawns inherits it.
2. **It lives in a closure.** No object a tool handler can reach holds it, so no
   tool response can serialise it even by accident.
3. **Everything out is scrubbed.** Every response and every error message passes
   through a scrubber that replaces the key — with and without its `0x` prefix,
   in any case, at any depth — with `[redacted]`.
4. **The chain id is asserted against the live node before the first
   signature**, and a mismatch hard-disables signing for the rest of the
   process:
   ```
   "signing": "off (hard-disabled by the chain-id guard): the RPC at … reports chain 1,
    not Aevum testnet 44005. …"
   ```
   `fiducia_health` applies the same guard from the chain id it already read, so a
   wrong-chain RPC switches the signer off on the first tool an agent calls
   rather than at the first signature.
5. **The signer is bounded to the vault.** It refuses any transaction not
   addressed to the configured vault, and any transaction carrying native value
   (the vault is not payable). The blast radius of the key is therefore exactly
   the vault's own rules — and for a mandated agent key, exactly
   `totalCap - spent`, on chain.

Never point this at a mainnet key. There is no mainnet deployment to point it at.

## Worked example: read the live vault, no key needed

Ask your MCP client to run `fiducia_health`, then `fiducia_hold` for id 1. Or drive
it over stdio directly — this is the whole session, with nothing configured:

```bash
pnpm build:mcp
node mcp/dist/index.js
```

then paste these two lines (the server speaks newline-delimited JSON-RPC on
stdin/stdout):

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"fiducia_health","arguments":{}}}
```

The `fiducia_health` payload, measured against the live vault at block 4,265,600:

```json
{
  "ok": true,
  "chainId": 44005,
  "chainIdMatches": true,
  "headBlock": "4265600",
  "vault": "0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369",
  "vaultHasCode": true,
  "token": {
    "address": "0x456569838f1d43009A91ebA4263147Afd7233483",
    "symbol": "tUSD8",
    "decimals": 6,
    "decimalsAsDocumented": true
  },
  "maxHoldDuration": {"seconds": "2592000", "days": 30},
  "nextHoldId": "8",
  "holdsOpened": "7",
  "solvency": {
    "balance": {"baseUnits": "2220000", "display": "2.22 tUSD8"},
    "owed":    {"baseUnits": "2220000", "display": "2.22 tUSD8"},
    "healthy": true
  },
  "vaultSource": "contracts/deployments/44005.json",
  "signing": "off (default): build tools return unsigned transactions"
}
```

That is a snapshot. The seeded vault is still being captured against, so
`headBlock`, `solvency` and the `fiducia_stats` counters will all have moved by
the time you run it; `chainId`, `decimals`, `maxHoldDuration` and `healthy` will
not.

Seven holds are seeded on that vault covering every state, so they work as
fixtures for any client: **1** and **2** `Active` and partially captured,
**3** `Captured`, **4** `Voided`, **5** `Reclaimed`, **6** `Active` and captured
by a mandated agent, **7** `Active` with a revoked mandate. The terminal three
never change again; the `Active` four accumulate captures as the demo runs.

A useful first tour, all read-only:

```
fiducia_health
fiducia_hold            {"id": 1}
fiducia_holds           {"merchant": "0xd1E3Aa808bEf97d516f35e239f42a3be96648893"}
fiducia_mandate         {"merchant": "0xd1E3Aa808bEf97d516f35e239f42a3be96648893",
                       "agent":    "0x8FE3f80AD74BB952DfD808e79C6b8227a1b4e67A"}
fiducia_quote_capture   {"id": 2, "amount": "550000"}
fiducia_quote_capture   {"id": 7, "amount": "100000",
                       "caller": "0x737A743516260253E072d6708D3E0ab4834d677C"}
fiducia_stats
fiducia_solvency
```

The last quote is the interesting one: the hold is live and the amount is within
its remainder, but the caller's mandate was revoked, so the vault refuses — and
you find that out from an `eth_call` instead of from a failed transaction.

## Error handling

A handler never throws out of the tool boundary. Every failure comes back as
`{"isError": true}` with one plain-language sentence, because a calling agent
has to be able to tell failure from success without parsing prose:

```json
{
  "isError": true,
  "content": [{"type": "text", "text": "`from` is required. Gas has to be estimated for the sender that will actually sign, because the vault's authority and tUSD8 allowance checks make the estimate sender-dependent. Pass the address of the wallet you will sign with — this server does not need its key."}]
}
```

Decoded vault reverts go through `humanizeTxError` / `describeFiduciaRevert` from
`@aevum/sdk`, the same functions the web app uses, so an agent and a human are
told the same thing in the same words. Raw hex never reaches the output: a long
hex run in a node message is elided to `0x…`.

All diagnostics go to **stderr**. stdout is the JSON-RPC channel, and a stray
write to it corrupts the session.

## Development

```bash
pnpm install
pnpm --filter @aevum/sdk build       # the MCP package depends on it
pnpm --filter @aevum/mcp build
pnpm --filter @aevum/mcp test        # vitest
pnpm --filter @aevum/mcp typecheck
```

The tests drive a real MCP client against the real server over the SDK's
in-memory transport, with the JSON-RPC layer stubbed underneath, because
`isError` is set by the tool boundary — a test that called handlers directly
would not prove the thing that matters. They cover the amount validator, the
scrubber, the chain-id guard, `isError` on every tool when the RPC is down, and
the build tools' calldata against the SDK's encoders.

## License

MIT.

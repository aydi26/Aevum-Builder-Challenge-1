# Aevum Testnet — verified reference

> Every value in this file was read **live from the chain / official sources** on
> 20 Nov, not copied from a blog post. Re-verify with `pnpm check:network`.

## Network parameters

| Field | Value |
|---|---|
| Network name | Aevum Testnet (official testnet of QDay.io) |
| Chain ID | `44005` |
| RPC (HTTPS) | `https://rpc-test.qday.info` |
| RPC (WebSocket) | **none published** — poll over HTTPS |
| Explorer | `https://explorer-test.qday.info` |
| Web faucet | `https://faucet.qday.info/en` — 5 tQDAY / 24h / address |
| Discord faucet | `/faucet <address>` in QDay Discord → 1 tQDAY + 5 tUSD8, once per account & address |
| Native gas token | tQDAY |
| Observed gas price | `1 gwei` (`1_000_000_000`) |
| Node client | `cdk-erigon/2.0-qday-v2.61.19-validium` |
| Add-network guide | https://wiki.qday.info/guide/start/add-network |

## tUSD8 — the challenge stablecoin

| Field | Value |
|---|---|
| Address | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| `name()` / `symbol()` | `tUSD8` / `tUSD8` |
| `decimals()` | **`6`** |
| Standard | ERC-20 |

**`decimals() == 6`, not 18.** This is the single most common source of
off-by-10^12 bugs in this challenge. `1 tUSD8 == 1_000_000` base units.
Never hardcode `parseEther`; always use `parseUnits(x, 6)` or the
`tusd8()` helper in `packages/aevum-sdk`.

tUSD8 is a **testnet token with no value**. No tokens are issued or promised
by the challenge.

## Engineering constraints that follow from the stack

The node is `cdk-erigon ... validium` — a Polygon CDK / zkEVM-family client,
not vanilla go-ethereum. Practical consequences:

1. **Compile for `evm_version = "paris"`.** solc ≥ 0.8.20 emits `PUSH0`
   (Shanghai) by default, which zkEVM-family chains have historically
   rejected or mispriced. `contracts/foundry.toml` pins `paris` — a free
   insurance policy. Do not bump it without testing a deploy first.
2. **Avoid Cancun-only opcodes**: `TSTORE`/`TLOAD` (transient storage),
   `MCOPY`, `BLOBBASEFEE`. Don't use `ReentrancyGuardTransient`; use the
   classic `ReentrancyGuard`.
3. **No WebSocket → no `eth_subscribe`.** Event watching must be
   `eth_getLogs` polling. viem: `watchContractEvent` with an explicit
   `poll: true` + `pollingInterval`.
4. **Treat confirmations as asynchronous and retryable.** Receipts can lag;
   the SDK's `waitForReceiptResilient` retries with backoff instead of
   throwing on the first timeout. Judging criterion 5 explicitly rewards
   this.
5. **Don't assume EIP-1559 semantics.** Legacy pricing at a flat 1 gwei is
   what the chain reports; let the client estimate rather than hardcoding
   `maxFeePerGas`.

## Account abstraction / identity primitives

The judging criteria mention "smart accounts, scoped session keys, spending
limits, and identity primitives" and "ERC-8004". As of this writing **no
canonical ERC-4337 EntryPoint, paymaster, or ERC-8004 registry address has
been published for Aevum testnet** in the public docs.

→ Open question for the team: ask in Discord whether a shared EntryPoint /
registry is deployed. If not, we implement these primitives **in our own
contracts** (a session-key-gated mandate account with spend caps and
revocation), which still satisfies the criterion and is arguably stronger
for the "ecosystem contribution" score. See `docs/IDEAS.md`.

## Quick verification commands

```bash
# chain is alive and is the right chain
cast chain-id     --rpc-url https://rpc-test.qday.info      # -> 44005
cast block-number --rpc-url https://rpc-test.qday.info

# tUSD8 sanity
cast call 0x456569838f1d43009A91ebA4263147Afd7233483 'decimals()(uint8)' \
  --rpc-url https://rpc-test.qday.info                      # -> 6

# your balances
cast balance $ADDR --rpc-url https://rpc-test.qday.info      # tQDAY (gas)
cast call 0x456569838f1d43009A91ebA4263147Afd7233483 \
  'balanceOf(address)(uint256)' $ADDR --rpc-url https://rpc-test.qday.info
```

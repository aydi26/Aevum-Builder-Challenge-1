# Aevum Testnet — verified reference

> Every value in this file was read **live from the chain / official sources**,
> not copied from a blog post. First pass 20 Nov; re-probed and **corrected
> 27 Nov 2026**. Re-verify with `pnpm check:network`.
>
> **Corrections made on 27 Nov.** Three statements in the 20 Nov version of this
> file were wrong and are fixed below. (1) "Don't assume EIP-1559 semantics" —
> EIP-1559 **is** live and type-2 transactions are the majority on chain.
> (2) "zkEVM-family chains reject `PUSH0`" — true of the family's history,
> **false of this node**: `PUSH0` executes and Shanghai is live. The Cancun ban
> is confirmed necessary. (3) The faucet row was optimistic; the web faucet gates
> on a **mainnet** balance held by the recipient. Each correction is a measured
> probe, shown inline so it can be re-run.

## Network parameters

| Field | Value |
|---|---|
| Network name | Aevum Testnet (official testnet of QDay.io) |
| Chain ID | `44005` |
| RPC (HTTPS) | `https://rpc-test.qday.info` |
| RPC (WebSocket) | **none published.** `eth_subscribe` → `{"code":-32000,"message":"notifications not supported"}`; a WS upgrade returns 200, not 101 |
| Explorer | `https://explorer-test.qday.info` — Blockscout v6.9.2-beta |
| Explorer API | `/api` (Etherscan-compatible) and `/api/v2` (native). `apikey` is ignored — no real key needed |
| Faucets | see [Faucets](#faucets) — the web faucet has a mainnet-balance gate |
| Native gas token | tQDAY (18 decimals) |
| `eth_gasPrice` | `1 gwei` (`1_000_000_000`) |
| `baseFeePerGas` | `0x7` — 7 wei, pinned. Cost is driven almost entirely by the priority fee |
| `eth_maxPriorityFeePerGas` | `0x3b9aca00` — 1 gwei, answers without erroring |
| Block time | **~1.0 s** (measured 1.08 s; the explorer reports 1010 ms) |
| Block gas limit | `0x1c9c380` — 30,000,000 |
| Node client | `cdk-erigon/2.0-qday-v2.61.19-validium-696f273f49d2af1995c062a5a94b91c3b38089cc/linux-amd64/go1.21.5` |
| CDK fork id | 12 |
| Namespaces enabled | `eth`, plus `zkevm_*`, `debug` and `trace` |
| JSON-RPC batching | supported |
| Rate limiting | none observed at 60 concurrent requests — no `429`, no `Retry-After`, no rate-limit headers |
| Add-network guide | https://wiki.qday.info/guide/start/add-network |

```bash
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"web3_clientVersion","params":[]}'
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["latest",false]}'
```

## Event subscription and log reads

**There is no public WebSocket, and `eth_getLogs` is range-limited to 1000
blocks.** At ~1 s blocks that is about **18 minutes** of history per request.

```bash
# 1001 blocks -> rejected
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getLogs","params":[{"fromBlock":"0x40DB00","toBlock":"0x40DEE9"}]}'
# {"error":{"code":-32000,"message":"block range too large, max range: 1000"}}
```

`fromBlock: "0x0"` with `toBlock: "latest"` fails identically. `{"blockHash":"0x…"}`
bypasses the limit for a single block.

> **Trap: omitting the block bounds returns `{"result":[]}` with no error.** It
> is indistinguishable from "this contract has no events". **Always set
> `fromBlock` and `toBlock` explicitly** and chunk to 1000.

`eth_subscribe` is unsupported, but **server-side filters work** —
`eth_newFilter`, `eth_newBlockFilter` and `eth_getFilterChanges` are all
functional. So "no WebSocket" is confirmed, while "therefore naive polling is the
only option" is not: use a filter for the live tail and chunked `eth_getLogs` for
backfill. Erigon filters are per-node and expire on idle, so chunking stays the
fallback rather than being replaced.

One packaging note: Cloudflare returns **403 to a `Python-urllib/*` User-Agent**.
`curl`, `requests`, `axios`, `undici` and `Go-http-client` all pass. A helper
script written with `urllib` will look like an outage.

## tUSD8 — the challenge stablecoin

| Field | Value |
|---|---|
| Address | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| `name()` / `symbol()` | `tUSD8` / `tUSD8` |
| `decimals()` | **`6`** |
| Standard | ERC-20 |
| Shape | **proxy** — `decimals()` is served by `delegatecall` into `0xD6bE708F41b07b2F4A7B48889b8e16626e317597` (seen in a live `forge script` trace, 27 Nov) |

That it is a proxy costs us nothing — we only ever call it through `IERC20` —
but it is worth knowing before someone tries to read its storage directly or
expects `cast code` on the token address to look like an ERC-20.

**`decimals() == 6`, not 18.** This is the single most common source of
off-by-10^12 bugs in this challenge. `1 tUSD8 == 1_000_000` base units.
Never hardcode `parseEther`; always use `parseUnits(x, 6)` or the
`tusd8()` helper in `packages/aevum-sdk`.

tUSD8 is a **testnet token with no value**. No tokens are issued or promised
by the challenge.

### tUSD8 is a Circle FiatToken fork behind an upgradeable proxy

This matters for anything that escrows it, so it is written down rather than
discovered later. Verified live on 27 Nov 2026:

| Property | Value |
|---|---|
| Proxy | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| Implementation | `0xD6bE708F41b07b2F4A7B48889b8e16626e317597` |
| Proxy pattern | Circle `FiatTokenProxy`'s unstructured-storage slot `0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3` (**not** EIP-1967 — that slot reads zero) |
| `version()` | `2` |
| `owner()` | `0x94ef5dB164e7BBf4149e298c5588C035Ea8E9C05` |
| `blacklister()` | `0x94ef5dB164e7BBf4149e298c5588C035Ea8E9C05` — same address as the owner |
| `masterMinter()` | `0x4d4b7031d35b74215bebe33f6af6e682ea99d0b1` |
| `paused()` | `false` |
| `totalSupply()` | `3,227,400.000000` |
| Verified on explorer | **no** — the source is not published |

```bash
# implementation behind the proxy
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getStorageAt","params":["0x456569838f1d43009A91ebA4263147Afd7233483","0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3","latest"]}'
# -> 0x000000000000000000000000d6be708f41b07b2f4a7b48889b8e16626e317597
```

**Useful half.** Being a FiatToken fork means the signed-authorization
primitives are there: EIP-2612 `permit` (`nonces(address)` responds) and
EIP-3009 `transferWithAuthorization` / `receiveWithAuthorization` /
`cancelAuthorization` (`authorizationState(address,bytes32)` responds). Gasless
authorize is therefore an engineering task, not research.

**Risky half, and it sits in the asset rather than in our contract.** The token
has a live admin surface: a blacklist, a pause, and an upgradeable
implementation. For an escrow like `PreAuthVault` the consequences are concrete —
if the **merchant** is blacklisted a capture reverts; if the **payer** is
blacklisted the refund path reverts and the hold cannot unwind; if the token is
**paused** every path reverts. The vault holds no admin powers of its own, so it
has no lever to route around any of this. This is identified, not solved;
designing for a blacklistable escrowed asset is a roadmap item in `README.md`,
not a claim.

## Faucets

The hardest step in the whole setup. Verified against the live faucet on
27 Nov 2026.

| Route | Gives | Limit | Catch |
|---|---|---|---|
| Web faucet, tQDAY — `https://faucet.qday.info/en` | 5 tQDAY | per 24 h per address | **The recipient address must already hold ~0.0001 ETH, or 1 USDT, or 1 USDC, on Ethereum mainnet.** A freshly generated wallet is rejected |
| Web faucet, tUSD8 | **1 tUSD8** | per 24 h, **shared** with the app's limit | Requires a Trellis Wallet email login |
| Discord — `/faucet <address>` | 1 tQDAY + 5 tUSD8 *(**UNVERIFIED** — not exercised)* | once per account & address | Requires joining the QDay Discord and reacting ✅ in `#verify`. This is the practical route |

The mainnet-balance gate **cannot be worked around**, because the check is on the
recipient: claiming to a funded address and forwarding does not help, since the
fresh address is the one being checked. Budget for this before a demo —
1 tUSD8 / 24 h is not enough to exercise a realistic 200.00 hold.

## Engineering constraints that follow from the stack

The node is `cdk-erigon ... validium` — a Polygon CDK / zkEVM-family client,
not vanilla go-ethereum. Practical consequences:

1. **We compile for `evm_version = "paris"`, but not for the reason usually
   given.** The folklore is that zkEVM-family chains reject `PUSH0`. That is
   true of the family's history and **false of this node**: Shanghai is live
   (block headers carry `withdrawalsRoot`) and `PUSH0` executes. Probed without
   deploying anything, via `eth_call` on raw bytecode:

   ```bash
   # PUSH1 0x42; PUSH0; MSTORE; PUSH1 0x20; PUSH0; RETURN
   curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
     --data '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":null,"data":"0x60425f5260205ff3"},"latest"]}'
   # -> {"result":"0x00…42"}   both offsets came from PUSH0, so it executed
   ```

   `paris` stays as **deliberate belt-and-braces for the prover path**, which
   `eth_call` cannot probe. Do not bump it without a successful testnet deploy.
2. **The Cancun ban is real, and verified.** `TSTORE`, `TLOAD`, `MCOPY` and
   `BLOBBASEFEE` each revert with `invalid opcode: <NAME>` — the node names the
   opcode, which makes the probe trustworthy in both directions:

   ```bash
   curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
     --data '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":null,"data":"0x60425c00"},"latest"]}'
   # -> {"error":{"code":-32000,"message":"invalid opcode: TLOAD"}}
   ```

   So no transient storage: don't use `ReentrancyGuardTransient`; use the classic
   `ReentrancyGuard`.
3. **No WebSocket → no `eth_subscribe`.** Event watching is `eth_getLogs`
   polling, chunked to 1000 blocks, or a server-side `eth_newFilter`. viem:
   `watchContractEvent` with an explicit `poll: true` + `pollingInterval`. See
   [Event subscription and log reads](#event-subscription-and-log-reads).
4. **Treat confirmations as asynchronous and retryable.** Receipts can lag;
   the SDK's `waitForReceiptResilient` retries with backoff instead of
   throwing on the first timeout, and reports a timeout as "unknown" rather than
   "failed". Judging criterion 5 explicitly rewards this.
5. **EIP-1559 is active — use it.** `baseFeePerGas` is present in the header and
   pinned at 7 wei, `eth_feeHistory` works, `eth_maxPriorityFeePerGas` returns
   1 gwei, and 39 of the 50 most recent on-chain transactions were type-2 when
   sampled on 27 Nov. Cost is driven almost entirely by the ~1 gwei priority fee.
   Let the client estimate; do not hardcode `maxFeePerGas`, and do not force
   legacy pricing.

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

## Deploying

The registry, the row format and the full operator sequence live in
`docs/DEPLOYMENTS.md`. This section is the command reference and the record of
how the verification endpoint was established.

Run everything from the **repository root** — that is the Foundry root — with no
`--root` flag, and after `pnpm install`, because the OpenZeppelin remapping
resolves out of `node_modules`.

`--rpc-url aevum` is the alias declared in `foundry.toml`, which expands
`${AEVUM_RPC_URL}` from `.env`. Pass the URL literally if you have no `.env`.

### Dry run (nothing signed, nothing sent)

```bash
forge script contracts/script/Deploy.s.sol --rpc-url aevum
```

Omitting `--broadcast` is the whole mechanism: the script body executes against
the live chain state, every preflight check runs for real, the vault is created
in simulation only, and no transaction is ever signed. Do this before every
broadcast. From an unfunded key it ends at `[4/4]` with
`DeployerHasNoGas(0x…)`, which means the first three checks passed against the
live node.

### Broadcast, then backfill the tx hash

```bash
forge script contracts/script/Deploy.s.sol --rpc-url aevum --broadcast

RUN=contracts/broadcast/Deploy.s.sol/44005/run-latest.json
forge script contracts/script/Deploy.s.sol --rpc-url aevum \
  --sig 'record(address,bytes32,uint256)' \
  "$(jq -r '.transactions[0].contractAddress' $RUN)" \
  "$(jq -r '.transactions[0].hash'            $RUN)" \
  "$(jq -r '.receipts[0].blockNumber'         $RUN)"
```

The second command exists because `forge script` broadcasts *after* the script
body has run, so the creation transaction has no hash while the record is being
written. See `docs/DEPLOYMENTS.md` for a PowerShell version.

### Seed and sweep

```bash
forge script contracts/script/SeedDemo.s.sol     --rpc-url aevum --broadcast
forge script contracts/script/SweepExpired.s.sol --rpc-url aevum --broadcast
```

`SeedDemo` needs `PAYER_PRIVATE_KEY` and `MERCHANT_PRIVATE_KEY` to be two
distinct funded keys — the vault rejects `authorize` when `merchant == payer`,
which is deliberate. `SweepExpired` should run from `SWEEPER_PRIVATE_KEY`, an
address unrelated to every hold, because that is what demonstrates `reclaim` is
permissionless.

### Source verification — **confirmed working**

The explorer at `https://explorer-test.qday.info` is **Blockscout**. Established
by probing it rather than by assuming:

| Probe | Result |
|---|---|
| `GET /api/v2/stats` | `200`, Blockscout v2 JSON (`average_block_time`, `gas_prices`, …) |
| `GET /api/v2/config/backend-version` | `{"backend_version":"v6.9.2-beta"}` |
| `GET /api?module=block&action=eth_block_number` | `200` — the Etherscan-compatible **v1** API is live at `/api` |
| `GET /api/v2/smart-contracts/verification/config` | `is_rust_verifier_microservice_enabled: true`; lists `v0.8.24+commit.e11b9ed9`; lists `paris`; supports `standard-input` and `flattened-code` |
| `GET /api/v2/smart-contracts?filter=solidity` | other participants already have contracts verified here with solc 0.8.24 + optimizer |

Verification needs **no API key** and no environment setup — the endpoint is
hardcoded in the `[etherscan]` block of `foundry.toml` precisely because
Foundry resolves that block eagerly and an unset `${VERIFIER_URL}` aborted
every verification command. `--verifier blockscout` is **mandatory**: Foundry
defaults to Sourcify, and Sourcify does not support chain 44005.

```bash
forge verify-contract <address> contracts/src/PreAuthVault.sol:PreAuthVault \
  --chain 44005 \
  --compiler-version v0.8.24+commit.e11b9ed9 \
  --num-of-optimizations 200 \
  --constructor-args "$(cast abi-encode 'constructor(address)' 0x456569838f1d43009A91ebA4263147Afd7233483)" \
  --verifier blockscout \
  --verifier-url https://explorer-test.qday.info/api/ \
  --watch
```

Proven end to end, with no verifier variables in the environment, against a
third-party contract that is already verified on this explorer — which
exercises the same endpoint and the same auth path without submitting anything:

```
$ forge verify-contract 0x6AD5470827E371eDcb0344Bb5ea88333fEcb9bF6 \
    contracts/src/PreAuthVault.sol:PreAuthVault \
    --chain 44005 --verifier blockscout \
    --verifier-url https://explorer-test.qday.info/api/
Start verifying contract `0x6AD5470827E371eDcb0344Bb5ea88333fEcb9bF6` deployed on 44005
Contract [contracts/src/PreAuthVault.sol:PreAuthVault] "0x6A…9bF6" is already verified. Skipping verification.
```

Foundry reached the verifier, authenticated with no key, and got a correct
answer. What remains unproven until we actually deploy is only whether *our*
bytecode matches — which is a property of our compiler settings, not of the
endpoint.

`--num-of-optimizations 200` and `v0.8.24+commit.e11b9ed9` must match
`foundry.toml`. If a mismatch ever makes verification fail, publish
`contracts/out/PreAuthVault.sol/PreAuthVault.json` (ABI + metadata + exact
compiler settings) and say so in the README; reproducible build settings satisfy
"verified source code" even without the explorer.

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

## Source verification

The explorer is Blockscout and verification works. Two gotchas: Foundry's
default verifier is **sourcify, which does not support chain 44005**, so
`--verifier blockscout` is mandatory; and the server **ignores `apikey`**, so no
real API key is needed despite `.env.example` carrying a `VERIFIER_API_KEY`
placeholder.

```bash
forge verify-contract <ADDR> contracts/src/PreAuthVault.sol:PreAuthVault \
  --chain 44005 --verifier blockscout \
  --verifier-url https://explorer-test.qday.info/api/ --watch
```

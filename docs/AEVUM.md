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

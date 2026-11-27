# Deployments — registry

The authoritative list of what we have put on chain. Judges check that the
addresses in the README exist on the explorer, so a stale or invented row here
reads as a broken submission.

**Nothing in this file is ever written from memory.** Every address, hash and
block number comes from `contracts/deployments/<chainId>.json`, which
`contracts/script/Deploy.s.sol` writes from values it read back off the chain.
Rows that are not yet real say `not yet deployed`. They do not say a plausible
hex string.

Explorer: <https://explorer-test.qday.info> · RPC: `https://rpc-test.qday.info`

## Our contracts

| Chain | Contract | Address | Explorer | Deploy tx | Block | Commit |
|---|---|---|---|---|---|---|
| Aevum Testnet (44005) | `PreAuthVault` | `0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369` | [address](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369) | [`0xe841a8dc…282f1738`](https://explorer-test.qday.info/tx/0xe841a8dcfc542713afa6a8df3d0cd23940366ea4ba0a64a5adc70a15282f1738) | 4253874 | `2620c36` |

**Source verification: passed.** Blockscout returned `Pass - Verified`. It needed
no API key, and it needed `--verifier blockscout` explicitly because Foundry
defaults to Sourcify and Sourcify does not support chain 44005. The exact
invocation is under [Verifying](#verifying) below.

Constructor argument: the tUSD8 address
`0x456569838f1d43009A91ebA4263147Afd7233483`. Deployer
`0xE7b7D74F2968697Da0545d298AD156A3e8867842`. 2,037,722 gas, which at a 7 wei
base fee and a ~1 gwei priority fee came to about 1.6e-11 tQDAY — gas is not a
constraint on this chain, the faucet is.

Post-deploy readback, asserted by the script before it wrote this record:
`token()` is tUSD8, `maxHoldDuration()` is 2592000 (30 days), `nextHoldId()` is
1, `totalHeld()` is 0, and `solvency()` is `(0, 0, true)`.

The commit column is the commit the deployed bytecode was built from. The source
in this repository still compiles to that bytecode; `AevumConstants.sol` has
changed since, but it is not in `PreAuthVault`'s compilation unit, so the
verified artifact is unaffected.

### Columns, and where each value comes from

| Column | Source |
|---|---|
| Address | `.vault` in `contracts/deployments/44005.json` |
| Explorer | `.explorer.vault` — same file, pre-rendered so it can be pasted |
| Deploy tx | `.deployTx` — empty until the backfill step below runs |
| Block | `.block` |
| Commit | `git rev-parse --short HEAD` **at the moment of the broadcast** |

The commit column is the one humans forget and the one that matters: without it
a redeploy is not diffable and "the deployed bytecode" is not a well-defined
thing.

## Known chain addresses (not ours)

| Name | Address | Notes |
|---|---|---|
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` | ERC-20, **6 decimals**, challenge stablecoin |
| tUSD8 implementation | `0xD6bE708F41b07b2F4A7B48889b8e16626e317597` | tUSD8 is a **proxy**; `decimals()` is served by `delegatecall` into this. Observed in a live script trace. |

## Deploying

The Foundry root is the repository root, so run these from there with no
`--root` flag. `pnpm install` must have run first — the OpenZeppelin remapping
resolves out of `node_modules`.

### 1. Dry run — always do this first

No `--broadcast`, so nothing is signed and nothing is sent. Every preflight
check still runs against the live node, which is the point: this is how you find
out that the RPC is wrong, the token address is wrong, or your key is unfunded,
without having spent anything.

```bash
forge script contracts/script/Deploy.s.sol --rpc-url aevum
```

A dry run from a key with no gas ends like this, and that is the correct
behaviour:

```
  [1/4] chain id is 44005
  [2/4] token address has code
  [3/4] token reports 6 decimals
  [4/4] deployer can pay for gas
Error: script failed: DeployerHasNoGas(0x…)
```

The four refusals and what each means:

| Revert | What is actually wrong |
|---|---|
| `WrongChain(actual, 44005)` | `--rpc-url` / `AEVUM_RPC_URL` points somewhere else |
| `TokenHasNoCode(token)` | `TUSD8_ADDRESS` is wrong, or you are on another network |
| `TokenHasNoDecimals(token)` | the address is a contract but not an ERC-20 |
| `TokenDecimalsMismatch(token, n, 6)` | not tUSD8 — binding would be wrong by 10^(n-6) |
| `DeployerHasNoGas(deployer)` | claim tQDAY at <https://faucet.qday.info/en> |

### 2. Broadcast

```bash
forge script contracts/script/Deploy.s.sol --rpc-url aevum --broadcast
```

The script re-reads the deployed vault and asserts `token()`, `totalHeld() == 0`,
`nextHoldId() == 1` and `maxHoldDuration() == 30 days` before it records
anything, then writes `contracts/deployments/44005.json` and prints the explorer
links and the two `.env` lines.

### 3. Backfill the transaction hash

`forge script` runs the script body in simulation and broadcasts afterwards, so
at the moment the record is written the creation transaction does not exist yet
and has no hash. The script writes `deployTx: ""` rather than inventing one.
Fill it in from the broadcast artifact:

```bash
RUN=contracts/broadcast/Deploy.s.sol/44005/run-latest.json

forge script contracts/script/Deploy.s.sol --rpc-url aevum \
  --sig 'record(address,bytes32,uint256)' \
  "$(jq -r '.transactions[0].contractAddress' $RUN)" \
  "$(jq -r '.transactions[0].hash'            $RUN)" \
  "$(jq -r '.receipts[0].blockNumber'         $RUN)"
```

No `jq` on Windows? PowerShell has it built in:

```powershell
$RUN = "contracts/broadcast/Deploy.s.sol/44005/run-latest.json"
$j   = Get-Content -Raw $RUN | ConvertFrom-Json
forge script contracts/script/Deploy.s.sol --rpc-url aevum `
  --sig 'record(address,bytes32,uint256)' `
  $j.transactions[0].contractAddress $j.transactions[0].hash $j.receipts[0].blockNumber
```

`record` re-checks that the address holds a contract and that its `token()`
matches `TUSD8_ADDRESS` before writing, so a pasted stale address is caught
rather than published.

### 4. Update this file and `.env`

Copy the row values out of `contracts/deployments/44005.json`, add
`git rev-parse --short HEAD`, and set `PREAUTH_VAULT_ADDRESS` /
`NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS` in `.env` from the lines the script printed.

## The registry file

`contracts/deployments/44005.json`, written by `vm.writeJson` so it is parsed
before it is written — a malformed document fails the deploy instead of
producing a registry no tool can read. Shape:

```json
{
  "chainId": 44005,
  "chainName": "Aevum Testnet",
  "vault": "0x…",
  "token": "0x456569838f1d43009A91ebA4263147Afd7233483",
  "tokenDecimals": 6,
  "deployer": "0x…",
  "block": 4252666,
  "timestamp": 1795776174,
  "deployTx": "0x…",
  "explorer": {
    "vault": "https://explorer-test.qday.info/address/0x…",
    "deployTx": "https://explorer-test.qday.info/tx/0x…"
  },
  "history": [ { "…": "the previous record, same shape, minus history" } ]
}
```

Writes are whole-file and idempotent: redeploying rewrites the document and
pushes the superseded record onto `history` (newest first, capped at 24) instead
of appending. An empty `deployTx` means "not recorded yet", never "no
transaction".

## Verifying the source

The QDay explorer is **Blockscout, backend `v6.9.2-beta`**, with the Rust
verifier microservice enabled, `solc v0.8.24+commit.e11b9ed9` available and
`paris` in its EVM-version list — all four read live from
`/api/v2/config/backend-version` and `/api/v2/smart-contracts/verification/config`.
No API key is needed.

No environment setup is needed — the endpoint is hardcoded in the
`[etherscan]` block of `foundry.toml`. `--verifier blockscout` is mandatory,
because Foundry defaults to Sourcify and Sourcify does not support chain 44005.

```bash
forge verify-contract <vault-address> contracts/src/PreAuthVault.sol:PreAuthVault \
  --chain 44005 \
  --compiler-version v0.8.24+commit.e11b9ed9 \
  --num-of-optimizations 200 \
  --constructor-args "$(cast abi-encode 'constructor(address)' 0x456569838f1d43009A91ebA4263147Afd7233483)" \
  --verifier blockscout \
  --verifier-url https://explorer-test.qday.info/api/ \
  --watch
```

`--num-of-optimizations 200` and the compiler version must match
`foundry.toml`, and the constructor argument must be the token address the vault
was actually bound to — read it back with
`cast call <vault> 'token()(address)' --rpc-url aevum` rather than assuming.

See the "Deploying" section of `docs/AEVUM.md` for how the endpoint was
confirmed.

## Checking a published address is real

```bash
# has code?
cast code <address> --rpc-url https://rpc-test.qday.info | head -c 20

# is it our vault, bound to the right token, and solvent?
cast call <address> 'token()(address)'                  --rpc-url https://rpc-test.qday.info
cast call <address> 'maxHoldDuration()(uint64)'         --rpc-url https://rpc-test.qday.info
cast call <address> 'solvency()(uint256,uint256,bool)'  --rpc-url https://rpc-test.qday.info
```

## Seeding the demo

A reviewer who opens an empty dashboard cannot tell it from a broken one.
`SeedDemo.s.sol` puts one hold in every state the UI can render, and
`SweepExpired.s.sol` produces the one state that depends on wall-clock time.

```bash
# needs PAYER_PRIVATE_KEY and MERCHANT_PRIVATE_KEY to be two distinct funded
# keys; AGENT_PRIVATE_KEY is optional and unlocks the two mandate holds
forge script contracts/script/SeedDemo.s.sol --rpc-url aevum --broadcast

# ... wait SEED_RECLAIM_DELAY_SECS (default 120s) ...

# run from SWEEPER_PRIVATE_KEY: a key that is not the payer, merchant or agent
# of any hold. That is the proof `reclaim` is permissionless.
forge script contracts/script/SweepExpired.s.sol --rpc-url aevum --broadcast
```

Both are safe to run without `--broadcast` first; `SweepExpired` will list the
holds it would reclaim and change nothing.

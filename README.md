<h1 align="center">⟡ PROJECT_NAME</h1>

<p align="center">
  <strong>ONE_LINE_PITCH</strong><br/>
  Built for <a href="https://qday.io/builder-challenge">Aevum Builder Challenge #1</a> on the Aevum testnet with tUSD8.
</p>

<p align="center">
  <a href="#"><img alt="chain" src="https://img.shields.io/badge/chain-Aevum%20Testnet%20·%2044005-5b4ce0"></a>
  <a href="#"><img alt="token" src="https://img.shields.io/badge/token-tUSD8%20·%206%20decimals-2ea043"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

> **Status:** scaffold complete, product scope being finalised. See [`docs/IDEAS.md`](./docs/IDEAS.md).
> **Testnet only.** tUSD8 is a test token with no value. No tokens are issued or promised.

---

## The problem

<!-- TODO: 3–4 sentences. Who is hurting, how much, and why existing rails fail
     them. Name a concrete user, not "businesses". -->

## What we built

<!-- TODO: the one flow, end to end. "A merchant does X, an agent does Y, the
     payer keeps control via Z." -->

## Live deployment

| Thing | Where |
|---|---|
| Demo app | _TBD_ |
| Demo video (3–5 min) | _TBD_ |
| Docker image | _TBD_ |

### Deployed contracts (Aevum testnet, chain `44005`)

| Contract | Address | Explorer |
|---|---|---|
| _TBD_ | `0x…` | [view](https://explorer-test.qday.info) |

Full history in [`docs/DEPLOYMENTS.md`](./docs/DEPLOYMENTS.md).

---

## Quickstart

Requires **Node ≥ 20**, **pnpm**, and **[Foundry](https://getfoundry.sh)**.

```bash
git clone <this-repo> && cd Aevum-Builder-Challenge-1
pnpm install

cp .env.example .env          # then fill PRIVATE_KEY (testnet key only!)
pnpm check:network            # verifies chain 44005 + tUSD8 decimals are still as documented

pnpm build:contracts          # forge build
pnpm test:contracts           # forge test
pnpm dev                      # http://localhost:3000
```

### Get test funds

Gas is paid in **tQDAY**, which is a *different balance* from your **tUSD8**.
You need both.

1. **tQDAY** — https://faucet.qday.info/en (5 tQDAY per 24h per address)
2. **tUSD8** — join the [QDay Discord](https://discord.gg/bYPhjmrSfK), react ✅ in
   `#verify`, then run `/faucet <your-address>` (1 tQDAY + 5 tUSD8, once per
   account and per address)

Check what landed:

```bash
pnpm check:network 0xYourAddress
```

### Deploy

```bash
forge script script/Deploy.s.sol:Deploy \
  --root contracts \
  --rpc-url https://rpc-test.qday.info \
  --private-key $PRIVATE_KEY \
  --broadcast
```

---

## Network reference

Every value below was read **live from the chain**, not copied from a blog post.
Re-verify any time with `pnpm check:network`.

| Field | Value |
|---|---|
| Network | Aevum Testnet (official testnet of QDay.io) |
| Chain ID | `44005` |
| RPC | `https://rpc-test.qday.info` |
| WebSocket | **none published** — all watching is HTTPS polling |
| Explorer | https://explorer-test.qday.info |
| Faucet | https://faucet.qday.info/en |
| Gas token | tQDAY |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` — ERC-20, **6 decimals** |
| Node client | `cdk-erigon/2.0-qday-v2.61.19-validium` |

Deeper notes, and the engineering constraints that follow from the CDK/validium
node, are in [`docs/AEVUM.md`](./docs/AEVUM.md).

---

## Architecture

See [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) for the full diagrams.

```
┌──────────────┐     ┌──────────────┐     ┌─────────────────────┐
│  app/        │     │ packages/    │     │ contracts/          │
│  Next.js UI  │────▶│ aevum-sdk    │────▶│ Solidity (Foundry)  │
│              │     │ (viem)       │     │   evm_version=paris │
└──────────────┘     └──────────────┘     └──────────┬──────────┘
                                                     │
                                          Aevum testnet · 44005
                                          tUSD8 (ERC-20, 6 dp)
```

### Repository layout

| Path | Contents |
|---|---|
| `contracts/` | Solidity + Foundry tests, scripts, deploy artifacts |
| `packages/aevum-sdk/` | **Reusable MIT SDK for Aevum** — chain def, tUSD8 helpers, resilient receipts, plain-language errors. Standalone; other builders can `pnpm add` it. |
| `app/` | Next.js interface |
| `scripts/` | Operational scripts (`check-network.ts`) |
| `docs/` | Architecture, Aevum reference, demo script, submission checklist |

---

## Tech stack

- **Contracts** — Solidity 0.8.24, Foundry (forge/cast/anvil), OpenZeppelin 5, `evm_version = paris`
- **SDK / app** — TypeScript 5.7, viem 2, Next.js, pnpm workspaces
- **Chain** — Aevum testnet (QDay), EVM-compatible, cdk-erigon validium
- **CI** — GitHub Actions: `forge fmt --check`, `forge test`, `tsc --noEmit`

## Security & controls

<!-- TODO once contracts exist. Judging criterion 7 wants all of these named
     explicitly: least-privilege scopes, session expiry, spend caps, instant
     revocation, explicit human approval, on-chain audit trail. -->

## Roadmap to mainnet

<!-- TODO. QDay mainnet launches in February — tie each item to that date. -->

## Contributing & reuse

The SDK in `packages/aevum-sdk` is MIT and intentionally decoupled from this
app — take it. Issues and PRs welcome.

## License

[MIT](./LICENSE).

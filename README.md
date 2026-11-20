<h1 align="center">⟡ Hold8</h1>

<p align="center">
  <strong>Authorize, capture, void — the card-rail primitive stablecoins are missing.</strong><br/>
  Built for <a href="https://qday.io/builder-challenge">Aevum Builder Challenge #1</a> on the Aevum testnet with tUSD8.
</p>

<p align="center">
  <a href="#"><img alt="chain" src="https://img.shields.io/badge/chain-Aevum%20Testnet%20·%2044005-5b4ce0"></a>
  <a href="#"><img alt="token" src="https://img.shields.io/badge/token-tUSD8%20·%206%20decimals-2ea043"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

> **Status:** scope locked, contracts in progress. Design in [`docs/SPEC-PREAUTH.md`](./docs/SPEC-PREAUTH.md).
> **Testnet only.** tUSD8 is a test token with no value. No tokens are issued or promised.

---

## The problem

Every card payment is really three operations: **authorize** a hold, **capture**
some or all of it later, or **void** it. Stablecoin rails implement only the last
step — an irreversible push — and that single missing primitive is why a hotel
can't take a crypto deposit, a fuel pump can't pre-authorize, a marketplace
can't hold a buyer's funds while the seller confirms, and an AI agent can't be
handed a budget it might not fully spend.

`approve()` is not a hold. An allowance doesn't stop the payer from spending the
same balance a second later, so the "reserved" funds can simply be gone by the
time the merchant captures.

## What we built

**Hold8** adds authorize / capture / void to tUSD8 on Aevum.

A payer authorizes a hold for a merchant, with a **mandatory expiry**. The funds
move into the vault, so the reservation is real. The merchant then captures what
is actually owed — partially, repeatedly, or not at all — and every un-captured
cent returns to the payer, automatically, when the hold is voided or expires.
There is **no admin function that can touch a hold**, including the deployer's.

On top of that sits a permission layer: a merchant can issue a **scoped mandate**
to an autonomous agent — per-capture cap, cumulative cap, hard expiry,
one-click revocation. A mandated agent can only move money *from a hold its
merchant already owns* *to that merchant*. It can never pick a destination, open
a hold, or void one. A leaked agent key cannot steal; at worst it captures what
the merchant was already owed, up to its cap.

> *"A hotel holds $200 of your tUSD8, charges $140 at checkout, and the rest
> returns to you on its own — and the agent that charged it could never have
> taken more than its mandate allowed."*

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
| `app/` | Next.js interface — merchant console and payer view |
| `agent/` | Deterministic capture/keeper agent running under a scoped mandate |
| `scripts/` | Operational scripts (`check-network.ts`) |
| `docs/` | Spec, architecture, Aevum reference, demo script, submission checklist |

---

## Tech stack

- **Contracts** — Solidity 0.8.24, Foundry (forge/cast/anvil), OpenZeppelin 5, `evm_version = paris`
- **Frontend** — Next.js 15 (App Router), wagmi 2 + RainbowKit 2, Tailwind CSS 4, React 19
- **SDK / agent** — TypeScript 5.7, viem 2, pnpm workspaces
- **Chain** — Aevum testnet (QDay), EVM-compatible, cdk-erigon validium
- **CI** — GitHub Actions: `forge fmt --check`, `forge test`, `tsc --noEmit`

## Security & controls

| Control | How it's enforced |
|---|---|
| **Least privilege** | A mandated agent can only capture *from a hold its merchant owns* *to that merchant*. It cannot choose a destination, open a hold, or void one. |
| **Spend caps** | Per-capture cap and cumulative lifetime cap, both checked on-chain at every capture. |
| **Session expiry** | Mandates carry a hard expiry. Holds carry a *mandatory* expiry, bounded by `MAX_HOLD_DURATION` — no indefinite locks. |
| **Instant revocation** | `revokeMandate(agent)` is unconditional and takes effect in the same block. No merchant or agent cooperation needed. |
| **Explicit approval** | Every payer action is previewed — amount, counterparty, cap, expiry — before signing, in plain language. |
| **No admin backdoor** | There is **no** owner function that can move, pause, or redirect a hold. Not even the deployer can touch escrowed funds. |
| **Auditability** | Every state change emits an event; the UI links each one to its explorer transaction. |

Invariants and the full revert matrix are in [`docs/SPEC-PREAUTH.md`](./docs/SPEC-PREAUTH.md).

## Roadmap to mainnet

QDay mainnet launches in **February**. In priority order:

1. **Gasless authorize** via ERC-2612 `permit`, so a payer signs once instead of
   approve-then-authorize.
2. **ERC-4337 smart accounts** for the agent, so mandates become session keys on
   a smart account rather than vault-local records.
3. **Multi-token holds** — the primitive is token-agnostic; only the tUSD8
   constant is not.
4. **Dispute path** — an optional arbitrator per hold, for marketplace use.
5. **Settlement batching** for merchants capturing hundreds of holds a day.
6. **Audit** of `PreAuthVault` before any mainnet deployment holding real value.

## Contributing & reuse

The SDK in `packages/aevum-sdk` is MIT and intentionally decoupled from this
app — take it. Issues and PRs welcome.

## License

[MIT](./LICENSE).

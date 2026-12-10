## The problem

Card rails run on three operations. An **authorization** reserves funds. A **capture** takes some or all of them, later. A **void** releases the rest.

Stablecoins have only the last step, and `transfer()` is that step.

The gap is measurable. Visa moved **$17 trillion** across **329 billion transactions** on those three verbs in FY2025; stablecoins moved **$28 trillion** on one. Visa's own framework gives a lodging authorization **30 days** to clear.

So a hotel cannot take a stablecoin deposit, a fuel pump cannot pre-authorize, a marketplace cannot hold a buyer's funds while a seller confirms, and an AI agent cannot be handed a budget it might not fully spend.

**`approve()` is not a hold.** An allowance does not stop the payer spending the same balance a second later, so the "reserved" money can simply be gone by the time the merchant captures. A hold has to move the money.

## How it works

A payer calls `authorize(merchant, amount, expiry)` and the tUSD8 **actually leaves their wallet** for the vault, under a mandatory expiry of at most 30 days.

The merchant captures part of it, or all of it, as many times as they like — strictly before that expiry. Every unit never captured goes back to the payer: on `void`, on the `captureAndClose` that settles and closes in one transaction, or on `reclaim` after expiry.

`reclaim` is **permissionless**. Anyone may trigger it, and the money can only ever reach the hold's recorded payer. A payer who loses their key is still made whole, and a keeper can unwind expired holds on everyone's behalf.

**There are exactly two destinations.** Money leaving a hold reaches its recorded payer or its recorded merchant and nowhere else — not the deployer, not an agent, not a fee address, because no code exists that could send it to one.

## Key features

- **Partial capture.** Reserve 200, charge the 140 actually owed, and the other 60 was never out of the payer's name.
- **Incremental authorization.** The hotel adds a night and the hold grows, instead of a second hold to reconcile.
- **A capture is barred at and after expiry.** Past the deadline the only reachable outcome is the money going back.
- **Delegated capture under an on-chain mandate** — a per-capture cap, a cumulative cap, a hard expiry and instant revocation, all checked inside the same code path that moves the tokens, not in a policy contract a trusted operator composes.
- **An agent may draw on an authorization, never destroy one.** `captureAndClose` is merchant-only and reverts `AgentMayNotClose` — because an agent allowed to close could wipe out a large hold with a one-cent capture.
- **22 named reverts across 20 external functions**, all published machine-readable in `llms.txt`, so a UI can tell a user *which rule* stopped them rather than that something did.
- **Zero admin functions over funds** in 8,974 bytes of runtime code: no owner, no pause, no upgrade, no sweep. Not even the deployer is a third destination.

## What you can check, rather than take on trust

- **240 tests pass.** 100% of lines, statements, branches and functions on the vault (159/159, 184/184, 40/40, 25/25). Nine of them print the money as English: `checkout: hotel captured 140.00, alice got 60.00 back, her balance is 860.00`.
- **14 stateful invariants, proven by breaking the contract on purpose.** Seven bugs were injected one at a time — a skipped `totalHeld` decrement, a dropped cap check, a `reclaim` paying the caller instead of the payer — and each was caught. A suite that has never failed is not evidence.
- **Nine mandate boundaries enforced on the live chain, seven of them real reverted transactions** carrying the exact error each advertised, hashes committed in `proof/mandate/`. A row that reverts with the *wrong* error fails the run.
- **`pnpm verify`** re-asserts every number above against the live chain in about ten seconds, with no key and no wallet, and exits non-zero on the first one that has drifted.

## Tech stack

Solidity · Foundry · OpenZeppelin · Aevum testnet (chain 44005) · tUSD8
TypeScript · viem · Next.js · wagmi / RainbowKit · Model Context Protocol

Beyond the app: **`@aevum/sdk`**, a reusable MIT TypeScript toolkit for Aevum (chain config, tUSD8 helpers, resilient receipts, plain-language errors) that any other builder can install, and a **14-tool MCP server** that exposes the vault to an AI client — read state, simulate a capture and get the decoded refusal back, build unsigned transactions.

## Honest about the prior art

The hold state machine is **not novel**. Coinbase and Base shipped the [Commerce Payments Protocol](https://github.com/base/commerce-payments) in March 2025 — MIT, six audits, live on Base mainnet. If you need a production authorize-and-capture escrow today, use that one.

What is unclaimed elsewhere is the combination: the mandate as a hold-state invariant inside the escrow itself rather than beside it, a permissionless release after expiry so funds cannot be stranded, a written specification produced before the code, and none of it existing on Aevum.

Within this challenge specifically: enumerating the field through the GitHub search API on 9 December returns **329 repositories**. Searching every README for the primitive returns **exactly one** — this one. Agent spend mandates, by contrast, appear in 166 of the 329, which is why the mandate here is presented as the safety control over *who may capture a hold*, and not as the headline.

## Hackathon requirements

| Required | Where |
|---|---|
| Public repo, clean readable code | MIT, public, `main` is the default branch |
| Evidence of Aevum integration | vault deployed and **source-verified** at `0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369` on chain 44005; 17 transactions listed in `docs/DEMO-SCRIPT.md`, each checked with `cast receipt` before being written down |
| Live deployment / working demo | the hosted app above, plus `forge test -vv` and keyless `cast call` commands for anyone who would rather not trust a URL |
| Documentation | `README.md`, `JUDGE.md`, `docs/ARCHITECTURE.md`, `docs/SPEC-PREAUTH.md`, `llms.txt` |

**Start here:** [`JUDGE.md`](https://github.com/aydi26/Aevum-Builder-Challenge-1/blob/main/JUDGE.md) — a 90-second check that installs nothing, a 10-minute one that clones, and the seven criteria mapped to artifacts.

*Testnet only. tUSD8 is a test token with no value. Nothing is audited and nothing is deployed to any mainnet.*

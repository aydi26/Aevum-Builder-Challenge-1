# Fiducia

**An escrowed payment hold for tUSD8 on the Aevum testnet: authorize a hold under a mandatory expiry, capture part or all of it, and every un-captured unit returns to the payer on void, close or expiry.**

[**For judges → JUDGE.md**](./JUDGE.md) · [**live app**](https://fiducia-aevum.vercel.app) · [**3-minute demo**](https://www.youtube.com/watch?v=OaDPMUO9f0o) · [llms.txt](./llms.txt) (machine-readable contract reference) · [**vault on the explorer**](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369) (source-verified) · [MCP server](./mcp/README.md) · [guardrail run](./proof/mandate/table.txt)

Built for [Aevum Builder Challenge #1](https://qday.io/builder-challenge). Testnet only; tUSD8 is a test token with no value. MIT licensed.

**Every number on this page is asserted, not quoted.** `pnpm verify` re-checks
all of them — the deployed bytecode size, the revert count, the solvency
identity, the committed guardrail run — against the live chain in about ten
seconds, with no key and no wallet, and exits non-zero on the first mismatch. If
a figure here has gone stale, that command is how you find out rather than
taking our word for it.

## At a glance

- **240 tests pass, and 9 of them are readable prose.** `forge test -vv` prints the money as money — `hotel captured 140.00, alice got 60.00 back, her balance is 860.00` — and one test prints an aligned ALLOWED/BLOCKED table of every mandate boundary. Quoted verbatim under [Try it](#1-the-contract-in-scenario-tests). Coverage is **100% of lines, statements, branches and functions** on the vault.
- **Nine mandate boundaries enforced on the live chain, seven of them as real reverted transactions** with the named error each advertised and a hash you can open. A row that reverts with the *wrong* error fails the run, so "blocked" means blocked for the advertised reason rather than blocked by something. Run it with `pnpm demo:mandate`; the committed output is in [`proof/mandate/`](./proof/mandate/).
- **14 stateful invariants, proven by deliberately breaking the contract.** Seven bugs were injected one at a time — a skipped `totalHeld` decrement, a dropped cap check, a `reclaim` paying the caller instead of the payer — and each was caught, with the failing assertion recorded. A suite that has never failed is not evidence; this one has, on demand.
- **22 named reverts across 20 external functions, every one published.** Every rejection has its own error with its own arguments, so a UI can say *which* rule stopped a capture rather than that something did. The full matrix is in [`llms.txt`](./llms.txt) and [`docs/SPEC-PREAUTH.md`](./docs/SPEC-PREAUTH.md). The compiled ABI reports 24: the extra two are `SafeERC20FailedOperation` and `ReentrancyGuardReentrantCall`, inherited from OpenZeppelin, and the SDK humanizes those too.
- **Zero admin functions over funds.** No owner, no pause, no upgrade path, no sweep, in 8,974 bytes of runtime code (`forge build --sizes`). Money can only ever reach a hold's recorded `payer` or `merchant`. Not even the deployer is a third destination.
- **A hold cannot be captured at or after its expiry**, and `reclaim` after expiry is **permissionless** — so a payer who lost their key is still made whole by any third party willing to pay the gas. `MAX_HOLD_DURATION` is 30 days; there is no indefinite lock.
- **The chain facts are asserted, not quoted.** `pnpm check:network` reads chain `44005`, `tUSD8.decimals() == 6` and a live supply of 3,227,400.00 tUSD8 off the node and exits non-zero if any of it has changed. Verified again on 27 Nov 2026.
- **Four mandate controls, enforced inside the vault rather than beside it.** A per-capture cap, a cumulative cap, a hard expiry and instant revocation are all checked in the one `_capture` path that moves the money — a single place where delegated spend is accounted, not a policy contract that a trusted operator composes. Six distinct named reverts cover the ways a delegated capture can be refused: `NotAuthorizedToCapture`, `MandateIsRevoked`, `MandateHasExpired`, `ExceedsPerCaptureCap`, `ExceedsTotalCap`, and `AgentMayNotClose` — an agent may draw on an authorization but never destroy it.

## The problem

Card rails run on three operations, not one. An **authorization** reserves funds. A **capture** takes some or all of them, later. A **void** releases the reservation. Only the final settlement step has a stablecoin equivalent, and `transfer()` is that step.

The volume behind those three verbs is not marginal. Visa reports **$17 trillion** in payments and cash volume across **329 billion transactions** for FY2025 ([Form 10-K](https://www.sec.gov/Archives/edgar/data/1403161/000140316125000089/v-20250930.htm)); Mastercard reports **$10.6 trillion** in gross dollar volume for FY2025 ([earnings release](https://www.sec.gov/Archives/edgar/data/1141391/000114139126000003/ma12312025-exx991xearnings.htm)). Stablecoins moved **$28 trillion** in adjusted volume in 2025 by [Chainalysis's measure](https://www.chainalysis.com/blog/stablecoin-utility-future-of-payments/) — comparable money, missing a primitive.

The gap is structural, and the card networks write down exactly how wide it is. Visa's authorization framework gives an estimated authorization at a lodging, vehicle-rental or cruise merchant **30 calendar days** to clear, a card-not-present authorization **10 days**, and an automated fuel dispenser preauthorization **two hours** ([Visa Business News AI13522](https://www.visa.com/vcom-assets/content/dam/VCOM/regional/na/us/support-legal/documents/authorization-framework-will-be-updated-to-simplify-authorization-processing-time-frames.pdf)). Stripe states the other half of the contract plainly: a hold can be captured for less than the authorized amount, and "if it expires before the funds are captured, the hold on funds is released" ([Stripe docs](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method)).

So a hotel cannot take a stablecoin deposit, a pump cannot pre-authorize, a marketplace cannot hold a buyer's funds while a seller confirms, and an autonomous agent cannot be handed a budget it might not fully spend.

**`approve()` is not a hold.** An allowance does not stop the payer spending the same balance a second later, so the "reserved" funds can simply be gone by the time the merchant captures. A hold has to move the money.

The same gap shows up one layer out, in who is allowed to capture. Visa ([Intelligent Commerce](https://usa.visa.com/about-visa/newsroom/press-releases.releaseId.21361.html)), Mastercard ([Agent Pay](https://investor.mastercard.com/investor-news/investor-news-details/2025/Mastercard-Unveils-Agent-Pay-Pioneering-Agentic-Payments-Technology-to-Power-Commerce-in-the-Age-of-AI/default.aspx)) and Stripe ([Shared Payment Tokens](https://docs.stripe.com/agentic-commerce/concepts/shared-payment-tokens)) each shipped agent payment controls independently, and each converged on the same three: a spending limit, a scoped and registered agent identity, and an expiry. That convergence is not a novelty claim — it is the reason the mandate in this repo has exactly those controls and puts them on-chain.

## Prior work

**This is not the first on-chain authorize-and-capture escrow, and the claim here is not that it is.**

Coinbase and Base shipped the [**Commerce Payments Protocol**](https://github.com/base/commerce-payments) in March 2025. It is MIT licensed, carries six audit reports in its `audits/` directory (three from Coinbase Protocol Security, three from Cantina/Spearbit), and is live on Base mainnet. Its `AuthCaptureEscrow` implements `authorize`, `capture`, `charge`, `void`, `reclaim` and `refund`, supports partial captures, and has an `authorizationExpiry` after which the payer reclaims. Scoped, capped, revocable agent spend authority is also established prior art: [ERC-7715](https://eips.ethereum.org/EIPS/eip-7715) defines wallet execution permissions, [Base Account Spend Permissions](https://docs.base.org/base-account/improve-ux/spend-permissions) ship the pattern in production, and [ERC-3009](https://eips.ethereum.org/EIPS/eip-3009) is the signed-authorization primitive underneath much of it. On the specification side, [HoldSpec](https://arxiv.org/abs/2610.14419) (arXiv:2610.14419, October 2026) models the card/PSP hold lifecycle in TLA+ and observes that what a merchant may do to a hold "is business logic that every payment service provider implements slightly differently and none of them specifies formally."

**If you need a production-grade, audited authorize-and-capture escrow on Base today, use the Commerce Payments Protocol.** This is a testnet submission exploring a different authority model, on a different chain, with the delegation policy folded into the escrow itself.

Here is what is actually different, each point checkable against the source linked above:

1. **The mandate is a hold-state invariant inside the same contract.** `PreAuthVault` stores a per-merchant, per-agent `Mandate{perCaptureCap, totalCap, spent, expiry, revoked}` and consumes it in the one `_capture` path that moves money. The Commerce Payments Protocol's `PaymentInfo` carries a single per-payment `maxAmount` — there is no cumulative ceiling across payments and no revocable delegate record in the escrow. Elsewhere (ERC-7715, Spend Permissions) the policy lives in a separate contract that a trusted operator composes. Here there is nothing to compose: the cap and the transfer are the same state transition.
2. **A different authority model.** In `AuthCaptureEscrow`, `authorize`, `capture` and `void` are each `onlySender(paymentInfo.operator)` and `reclaim` is `onlySender(paymentInfo.payer)`. In Fiducia there is no operator role at all: the **merchant** captures and voids, the **payer** opens and tops up, and `reclaim` after expiry is **permissionless** — anyone may trigger it and the funds can only go to the recorded payer. A lost payer key cannot strand a hold, and a keeper can unwind expired holds on everyone's behalf.
3. **A mandated agent cannot destroy an authorization, only draw on it.** Capture authority and *close* authority are separate: `captureAndClose` is merchant-only and reverts `AgentMayNotClose`. This matters because closing a hold returns the whole un-captured remainder, so an agent permitted to call it could wipe out a large authorization with a trivial capture — no money reaching the agent, but the merchant losing the hold, and the damage scaling with the merchant's open holds instead of with the mandate's cumulative cap. We shipped that bug and the unit suite caught it; the fix is the sharpest form of the least-privilege claim, and it is one a value-conservation invariant cannot see, which is why it has its own test rather than being assumed covered.
4. **Capture is barred at and after expiry**, so once the deadline passes the only reachable outcome is the money going back. Worth stating because the written spec allowed a capture any time a hold was `Active` and the implementation deliberately tightened it; worth *not* overclaiming because the Commerce Payments Protocol makes the same choice (`AfterAuthorizationExpiry`). Convergence, not novelty.
5. **A deterministic worker, not a trusted operator.** Captures are driven by a TypeScript worker with no model in the loop and no discretion beyond what the mandate permits — not an operator EOA holding protocol-level authority over the payment's whole lifecycle.
6. **The specification came before the code.** [`docs/SPEC-PREAUTH.md`](./docs/SPEC-PREAUTH.md) fixes the state machine, the storage layout, six numbered invariants and the revert matrix, and [`llms.txt`](./llms.txt) publishes every named revert per method in machine-readable form. That is the gap HoldSpec names, filled for an on-chain escrow.
7. **None of this exists on Aevum.** The deployment, and the reusable [`@aevum/sdk`](./packages/aevum-sdk) that makes the chain's quirks survivable for the next builder, are the ecosystem contribution.

And within this challenge specifically: enumerating the field through the GitHub search API on **9 December 2026** returns **329 repositories**, 317 of which name `tUSD8` or chain `44005` themselves. Searching every one of their READMEs for the primitive — `function capture`, `captureAndClose`, `partial capture`, `pre-authoriz*` — returns **exactly one repository, this one**. Three competitors reach for the card-rail analogy as motivation and none builds it. Agent spend mandates, by contrast, appear in 166 of the 329. Scoped agent spend mandates, by contrast, are the single most crowded cluster in the field — which is precisely why the mandate here is presented as the safety control governing *who may capture a hold*, and not as the headline. Methodology and what the scan missed: [`docs/IDEAS.md`](./docs/IDEAS.md).

## Try it

Requires **Node ≥ 22.13**, **pnpm**, and [**Foundry**](https://getfoundry.sh). Node 20 LTS is not enough: pnpm 11 imports `node:sqlite`, which arrived in 22.5, and `pnpm install` fails before anything else runs.

```bash
git clone --recurse-submodules <this-repo> && cd Aevum-Builder-Challenge-1
pnpm install
pnpm --filter @aevum/sdk build
```

Three commands, and each earns its place. `--recurse-submodules` because `forge-std` is a submodule. `pnpm install` before any `forge` command, because the OpenZeppelin remapping resolves out of `node_modules`. And the SDK build because the agent, the MCP server and the workspace typecheck all import `@aevum/sdk` from its compiled `dist/` — without it they fail with `ERR_MODULE_NOT_FOUND`, and the typecheck failure in particular masquerades as a real type error in `agent/src/worker.ts`. It takes about 16 seconds. (Steps 4 and 6 below run it for you; steps 2 and 3, and `pnpm typecheck`, do not.)

### 0. Check this page before you read it

```bash
pnpm verify
```

Ten seconds, no key and no wallet. It reads the vault off chain 44005 and
asserts the figures printed below against it — the 8,974-byte runtime, the 22
named reverts, `balance == owed`, `authorized == captured + returned + held`,
and the nine mandate boundaries in [`proof/mandate/`](./proof/mandate/) with
seven of them really reverted, each for the error it advertised. One pass line
per claim, non-zero exit on the first that has drifted.

The deployed-bytecode size is the sharpest line in that output: it can only
match if the contract answering on chain 44005 is the one these files compile
to. (Run `forge build` first and the compiled ABI is checked too; without it
that line reports SKIP rather than quietly passing.)

### 1. The contract, in scenario tests

No keys, no gas, no network. This is the fastest way to see whether the primitive behaves.

```bash
forge test -vv
```

Real output from this commit — `240 tests passed, 0 failed, 0 skipped`. The nine scenario tests print this:

| Line | What it shows |
|---|---|
| `alice checks in: 200.00 held by the hotel until checkout, her spendable balance is now 800.00` | The hold is escrowed, not approved. Her spendable balance actually drops. |
| `checkout: hotel captured 140.00, alice got 60.00 back, her balance is 860.00` | Partial capture and the return of the remainder, in one transaction, with no refund leg. |
| `pump authorized 80.00, dispensed 47.35, released 32.65` | A generous ceiling captured down to the cent. The payer never risked the difference. |
| `alice adds a night: the hold is now 320.00, still one hold, id 1` | Incremental authorization, not a second hold to reconcile. |
| `hold expired unclaimed: passerby triggered the release, alice is back to 1000.00, passerby got 0.00` | `reclaim` is permissionless *and* pays only the payer. The stranger gets nothing but the gas bill. |
| `at expiry the merchant's capture reverts with HoldExpired; only release remains` | Past expiry the payer's guarantee is unconditional. |
| `mandate expired with no merchant action: the agent is inert, headroom is 0.00` | The mandate stops on its own. No revocation transaction required. |
| `after 3 holds, 2 captures, 1 void, 1 top-up and 1 reclaim: vault balance 0.00, owed 0.00` | Solvency closes out at zero across a mixed sequence — nothing created, nothing lost. |

And the one that matters most, printed as an aligned table by `test_scenario_theAgentIsStoppedAtEveryBoundaryByTheContractItself`:

```
mandate granted: at most 60.00 per capture, 150.00 in total, hard expiry in 24h
  ALLOWED    45.00  inside both caps          -> captured, spent 45.00 of 150.00
  BLOCKED    90.00  over per-capture cap      -> revert ExceedsPerCaptureCap(90.00, 60.00)
  BLOCKED    60.00  over cumulative cap       -> revert ExceedsTotalCap(165.00, 150.00), spent stays 105.00
  BLOCKED    10.00  caller holds no mandate   -> revert NotAuthorizedToCapture
  BLOCKED     void  agent is capture-only     -> revert NotMerchant
  BLOCKED     0.01  close would dump the rest -> revert AgentMayNotClose
  BLOCKED     5.00  after revocation          -> revert MandateIsRevoked
```

Every BLOCKED row is the contract refusing, with a distinct named error. A sibling test spends a leaked agent key as hard as it can against a 900.00 hold and reports the blast radius: `agent key fully abused against a 900.00 hold: it extracted 100.00 and stopped`.

The sixth row is there because writing this suite found a real bug. A mandated agent could call `captureAndClose`, which returns the whole un-captured remainder to the payer — so a mandate capped at 1 tUSD8 per capture could close a 500 tUSD8 hold with a one-unit capture. No money could reach the agent, so it was never theft; it was destruction of the merchant's own authorization, and the damage scaled with the merchant's open holds rather than with the mandate's cumulative cap. Closing a hold is now merchant-only.

### 2. The agent, in dry run

No keys, no gas — the worker reads holds and prints the captures it *would* make, with the mandate rule that permits each one.

```bash
pnpm agent:dry-run
```

Real output, with no keys and no `.env` — it resolves the vault through `@aevum/sdk` and cross-checks every row against the chain with `eth_call`:

```
4 captures, 0.18 tUSD8 in total:
┌──────┬─────────┬──────────────────┬──────────────────────────┐
│ hold │ capture │ bound by         │ contract says (eth_call) │
├──────┼─────────┼──────────────────┼──────────────────────────┤
│   #1 │    0.05 │ perCaptureCap    │ ALLOWED                  │
│   #2 │    0.05 │ perCaptureCap    │ ALLOWED                  │
│   #6 │    0.05 │ perCaptureCap    │ ALLOWED                  │
│   #7 │    0.03 │ lifetimeHeadroom │ ALLOWED                  │
└──────┴─────────┴──────────────────┴──────────────────────────┘
  #7 is permitted because 0.03 tUSD8 ≤ 0.05 tUSD8 per-capture cap,
     ≤ 0.03 tUSD8 lifetime headroom, ≤ 0.18 tUSD8 remaining,
     mandate live until 4 December 2026 at 16:14 UTC.

Nothing was signed. Re-run with --execute to act on this plan.
```

The `bound by` column is the point: hold #7 is capped at 0.03 by the **cumulative** ceiling rather than the per-capture one, so you can see which rule is actually binding on each row rather than being told the plan is within policy.

The worker is **deterministic TypeScript with no model in the loop** — a deliberate choice, not a limitation. Its decisions are reproducible, auditable, and have no prompt to inject. `--sweep-only` runs it as a pure keeper that reclaims expired holds and needs **no mandate and no capture key at all**, which is the honest shape of `reclaim` being permissionless.

To see the boundaries enforced rather than described, run `pnpm demo:mandate` — covered next.

### 3. The mandate boundaries, enforced on chain

The showpiece. Nine scenarios run against the live vault; **seven of them are real reverted transactions** with the named error each one advertised, and a hash you can open.

```bash
pnpm demo:mandate            # broadcasts; needs the three funded keys
pnpm demo:mandate --dry-run  # simulates only, no gas, safe in CI
```

```
9 scenarios · 2 CAPTURED · 7 REVERTED · 0 LEAKED · 0 BROKEN · 0 MISLABELED

┌──────────┬────────┬───────┬────────┐
│ account  │ before │ after │ change │
├──────────┼────────┼───────┼────────┤
│ vault    │   2.17 │  2.12 │  −0.05 │
│ merchant │   1.17 │  1.22 │  +0.05 │
│ payer    │   1.66 │  1.66 │  ±0.00 │
│ agent    │   0.00 │  0.00 │  ±0.00 │
└──────────┴────────┴───────┴────────┘

agent's own balance  unchanged at 0.00 tUSD8 — a mandate moves money to the
                     merchant, never to the agent
books                close: the vault is down exactly 0.05 and the merchant up
                     exactly 0.05

PASS — every allowed row captured, every blocked row reverted with exactly the
advertised error.
```

The run covers: a capture inside the caps, over the per-capture cap, over the
cumulative cap, the payer trying to capture their own hold, the agent trying to
`void`, the agent trying `captureAndClose`, after the mandate expires, after
revocation, and then a **fresh mandate working again** — because a kill switch
that cannot be reset is a brick, not a control.

Three things make this evidence rather than a demo:

- **`MISLABELED` is a failure outcome.** A row that reverts with a *different*
  error than advertised fails the whole run. Without that, "blocked" only means
  something refused the call — it could have been the remaining amount rather
  than the cap. It also forces the fixtures to be honest: the over-cap row
  attempts 0.10 tUSD8 against a 1.07 tUSD8 remainder, ten times clear, so it
  cannot revert `CaptureExceedsRemaining` by accident.
- **The expiry row waits out real chain time.** You cannot `vm.warp` a live
  chain, so it grants a 45-second mandate and counts down.
- **The pure advisory mirror in `agent/src/mandate.ts` agreed with the contract
  on all nine rows**, reported as a result rather than assumed — so the
  client-side preview and the chain tell a user the same story.

The exact stdout and a structured JSON result are committed at
[`proof/mandate/`](./proof/mandate/), because an artifact in the repository
outlives a demo URL.

### 4. The vault as agent tools, over MCP

```bash
pnpm build:mcp   # then point any MCP client at .mcp.json
```

`.mcp.json` ships with **no private key**, so opening this repository in an MCP
client gives you working read-only tools against the live vault immediately.
Twelve of the fourteen tools are read-only; the write path returns **unsigned**
transactions for your own wallet to sign.

The tool worth trying is `fiducia_quote_capture`: it simulates a capture over
`eth_call` and returns the decoded custom error as a sentence, so an agent
learns *why* an action would be refused **before spending gas** — the same
guarantee the UI gives a human.

Autonomous signing is opt-in, and when enabled the secret is deleted from the
environment so nothing spawned inherits it, held only in a closure, scrubbed
from every output, and the chain id is asserted against the live node before the
first signature.

### 5. A full authorize / capture / void on Aevum

Needs a funded testnet key. Gas is **tQDAY**; the money is **tUSD8**; they are different balances and you need both.

```bash
cp .env.example .env            # fill PRIVATE_KEY — testnet key only
pnpm check:network 0xYourAddress
```

```bash
# with $VAULT set to the deployed vault and $RPC to https://rpc-test.qday.info
cast send $TUSD8 'approve(address,uint256)' $VAULT 200000000 --rpc-url $RPC --private-key $PRIVATE_KEY
cast send $VAULT 'authorize(address,uint256,uint64)' $MERCHANT 200000000 $EXPIRY --rpc-url $RPC --private-key $PRIVATE_KEY
cast call $VAULT 'getHold(uint256)' 1 --rpc-url $RPC
cast send $VAULT 'captureAndClose(uint256,uint256)' 1 140000000 --rpc-url $RPC --private-key $MERCHANT_KEY
cast call $VAULT 'solvency()(uint256,uint256,bool)' --rpc-url $RPC
```

Note the amounts: `200000000` is 200.00 tUSD8, because **tUSD8 has 6 decimals**. `parseEther`-shaped numbers are wrong by a factor of 10^12 here.

`$VAULT` is `0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369` — see [Testnet deployment](#testnet-deployment), which also lists seven holds already on chain that you can read with no key at all. Faucets, and the gating that surprised us, are documented in [`docs/AEVUM.md`](./docs/AEVUM.md#faucets); budget for the ceiling being roughly 5 tUSD8 per claim, which is why the seeded amounts are in cents rather than hundreds.

### 6. The app

```bash
pnpm dev          # builds @aevum/sdk first, then serves http://localhost:3000
```

The merchant console and payer view read live chain state. `pnpm typecheck` depends on the SDK having been built, so run `pnpm build` (or `pnpm dev` once) before it in a fresh clone.

## How the hold works

```mermaid
flowchart LR
    P(["Payer"])
    M(["Merchant"])
    A(["Agent, under a mandate"])
    W(["Anyone at all"])

    subgraph vault ["PreAuthVault — no owner, no pause, no upgrade, no sweep"]
        H["One hold<br/>amount · captured · mandatory expiry"]
    end

    P ==>|"authorize — the tUSD8 leaves the wallet.<br/>This is the part an allowance cannot do."| H
    P -->|"increaseAuthorization — the hold grows,<br/>rather than a second one being opened"| H

    H ==>|"capture — part of it, more than once,<br/>strictly before the expiry"| M
    H -->|"captureAndClose — merchant only:<br/>take what is owed and close"| M

    H ==>|"void · captureAndClose · reclaim —<br/>every unit never captured, always"| P

    A -.->|"capture only, and only on its own<br/>merchant's holds: per-capture cap,<br/>lifetime cap, hard expiry, instant revocation"| H
    W -.->|"reclaim, once the expiry has passed.<br/>The money still goes to the payer."| H
```

**Those are the only two destinations.** Money leaving a hold reaches its recorded
`payer` or its recorded `merchant` and nowhere else — not the deployer, not an
agent, not a fee address, because there is no code that could send it to one.
The thick arrows are the three card-rail operations; everything else on the
diagram is a bound on who may pull them.

A payer calls `authorize(merchant, amount, expiry)`. The vault pulls the tUSD8 in with `transferFrom`, credits the hold with **what actually arrived**, and the hold is `Active`. Expiry is mandatory: it must be in the future and no further out than `MAX_HOLD_DURATION`, which is 30 days.

`Active` is the only mutable state. While a hold is active and before its expiry:

- the **payer** may `increaseAuthorization(id, extra)` — the hotel adds a night, growing one hold rather than opening a second;
- the **merchant**, or an agent inside its mandate, may `capture(id, amount)` as many times as it likes up to the authorized total. The hold becomes `Captured` the moment the captures exhaust it;
- `captureAndClose(id, amount)` is the checkout path: take what is owed, return the remainder to the payer, close the hold, one transaction;
- the **merchant** may `void(id)`, returning the whole remainder to the payer. `void` stays available after expiry, because its destination is the payer either way.

At or after expiry the merchant's capture reverts with `HoldExpired`, and the only reachable transition is `reclaim(id)`, which **anyone** may call. The remainder goes only to the recorded payer. `Captured`, `Voided` and `Reclaimed` are terminal — no hold can be resurrected.

Three properties hold in every block, asserted as tests rather than promised in comments: `captured <= amount`; the vault's tUSD8 balance is never less than the sum of what it owes (`solvency()` returns it as a boolean you can read yourself); and the payouts for a hold sum to exactly the amount put in. Funds leaving a hold reach only its `payer` or its `merchant` — no third address is reachable, including the deployer's.

The storage layout, the six numbered invariants and the complete revert matrix are in [`docs/SPEC-PREAUTH.md`](./docs/SPEC-PREAUTH.md). Every named revert, per method, in machine-readable form, is in [`llms.txt`](./llms.txt).

## The agent mandate

A merchant calls `grantMandate(agent, perCaptureCap, totalCap, expiry)`. From then on that agent may call `capture` on that merchant's holds, and nothing else — **not `captureAndClose`**, which reverts `AgentMayNotClose` for anyone who is not the merchant, and not `void`, which reverts `NotMerchant`. Four controls bound what it can draw, all checked on-chain in the same code path that moves the tokens:

| Control | Enforcement | Revert |
|---|---|---|
| Per-capture cap | `amount <= perCaptureCap` | `ExceedsPerCaptureCap(requested, cap)` |
| Cumulative cap | `spent + amount <= totalCap`, `spent` monotonic | `ExceedsTotalCap(wouldSpend, totalCap)` |
| Hard expiry | `block.timestamp < mandate.expiry` | `MandateHasExpired(merchant, agent, expiry)` |
| Instant revocation | `revokeMandate(agent)`, effective the same block, no cooperation needed | `MandateIsRevoked(merchant, agent)` |

What is left out matters as much. A mandated agent **cannot choose a destination** — captures pay the hold's recorded merchant — and cannot open a hold, void one, top one up, or touch another merchant's holds. Re-granting a mandate resets `spent` to zero, so "how much can this agent still take" never depends on history the merchant has forgotten; the previous mandate stays in the event log. `mandateHeadroom(merchant, agent)` returns, in one call, the number a UI should print next to the kill switch: zero if revoked, expired or exhausted.

The practical claim is bounded and testable: **a leaked agent key cannot steal.** At worst it captures what the merchant was already owed, up to `totalCap`, and the test suite spends a leaked key as hard as it can to measure exactly that.

## What is real and what is simulated

| Real, on this commit | Simulated, or not yet |
|---|---|
| The contract and its 22 named reverts — `forge build` and `forge test -vv` reproduce everything quoted above | The **test suite** escrows `MockTUSD8`, a local 6-decimal mock. The **deployed vault** escrows the real tUSD8 |
| **The deployment**: vault live and source-verified, seven holds seeded through every state, 17 transactions you can open — all listed in [`docs/DEMO-SCRIPT.md`](./docs/DEMO-SCRIPT.md) and each verified with `cast receipt` before being written down | The hosted app at [fiducia-aevum.vercel.app](https://fiducia-aevum.vercel.app) is a **preview deployment** with no WalletConnect project id, so injected wallets connect and the mobile QR path does not |
| **The permissionless reclaim**, performed by an address with no relationship to the hold, which received nothing and paid the gas | The agent's mandate is granted by us to our own worker. No third party has delegated anything to it, and none is implied |
| **The guardrail table**: nine scenarios run against the live vault, seven of them reverted transactions with the named error each advertised, all nine hashes re-checked with `cast receipt` before being written down | The worker runs on demand, not as a hosted service. There is no uptime to report |
| Chain facts asserted live against the node: chain `44005`, `decimals() == 6`, supply 3,227,400.00 tUSD8, gas price 1 gwei, base fee 7 wei, ~1 s blocks | Amounts are in **cents**, not hundreds, because the faucet gives about 5 tUSD8 per 24 h. The primitive does not care; a screenshot would look better with bigger numbers and we are not going to fake them |
| `eth_getLogs` behaviour, `eth_subscribe` rejection, PUSH0 acceptance and `TLOAD` rejection — each probed over JSON-RPC, outputs in [`docs/FRICTION-LOG.md`](./docs/FRICTION-LOG.md) | No audit, no mainnet, no economic security of any kind |
| `@aevum/sdk` — chain definition, 6-decimal helpers, resilient receipts, `humanizeTxError`, and an ABI checked against the compiled artifact so it cannot drift | The seeded holds were created by us, not by third-party users. There is no external usage to report and we are not implying any |

## Testnet deployment

Live on Aevum testnet, chain id **44005**, and **source-verified on the explorer**.

| Contract | Address | Explorer |
|---|---|---|
| `PreAuthVault` | `0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369` | [address, verified source](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369) |
| tUSD8 (not ours) | `0x456569838f1d43009A91ebA4263147Afd7233483` | [token](https://explorer-test.qday.info/token/0x456569838f1d43009A91ebA4263147Afd7233483) |

Deploy transaction [`0xe841a8dc…282f1738`](https://explorer-test.qday.info/tx/0xe841a8dcfc542713afa6a8df3d0cd23940366ea4ba0a64a5adc70a15282f1738), block 4,253,874, 2,037,722 gas. The machine-readable record is [`contracts/deployments/44005.json`](./contracts/deployments/44005.json).

### Holds you can read right now

The vault is seeded so a reviewer never opens an empty dashboard. Ids **1 to 7**
were created to cover every state the UI can render, one each:

| Hold | State | Amount |
|---|---|---|
| #1 | `Active`, and the agent demo's subject | 1.20 tUSD8 authorized |
| #2 | `Active`, partially captured | 0.40 of 0.95 |
| #3 | `Captured` | 0.39 of 0.49 |
| #4 | `Voided` | 0.75 returned |
| #5 | `Reclaimed` after expiry | 0.18 returned |
| #6 | `Active`, captured by a mandated agent | 0.25 under a live mandate |
| #7 | `Active`, mandate revoked | 0.18 |

Higher ids exist too, from `pnpm e2e:lifecycle` and `pnpm demo:mandate` runs —
each of those opens fresh holds and settles them, so they accumulate. **The
amounts on the `Active` rows above will have moved**, because the agent demo
captures from them under its mandate. The states are what the table is for; read
the current figures off the chain.

Read it yourself with no key and no wallet:

```bash
cast call 0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369 \
  'stats()((uint64,uint64,uint64,uint64,uint128,uint128,uint128,uint128))' \
  --rpc-url https://rpc-test.qday.info

cast call 0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369 \
  'solvency()(uint256,uint256,bool)' --rpc-url https://rpc-test.qday.info
```

`stats()` returns, in order: **holds opened, captured, voided, reclaimed, then
total authorized, captured, returned, and the share captured by mandated
agents.** Amounts are 6-decimal, so `1820000` is `1.82 tUSD8`.

**The numbers will be larger than the seven holds above, and that is the point
— the vault is live and we keep using it.** So rather than quote a figure that
goes stale the moment anyone touches the contract, here is the invariant that
holds in every block, whatever you read:

```
totalAuthorized  ==  totalCaptured + totalReturned + totalHeld
```

and `solvency()` must report `balance >= owed`, which for this vault is always
exact equality because it never lends out what it holds. Check both against
whatever `stats()` gives you; if either fails, the vault is broken and this
README is wrong. `pnpm e2e:lifecycle` asserts both after every state change,
and `contracts/test/PreAuthVault.invariant.t.sol` defends them against random
action sequences.

One hold reached `Reclaimed` through a transaction sent from
`0x3b8EFe3c178a86B056D5A74c5a117C1C9F477B86`, an address with no relationship to
any hold. It received nothing and paid the gas. That is what turns "`reclaim` is
permissionless and pays only the payer" from a sentence in this README into a
transaction you can open — it is in the log in
[`docs/DEMO-SCRIPT.md`](./docs/DEMO-SCRIPT.md).

One number worth stating because it surprised us: the entire deployment cost **1.6 × 10⁻¹¹ tQDAY**. The base fee sits at 7 wei and only the ~1 gwei priority fee is real, so gas is not a meaningful constraint on this chain — the faucet is (see [`docs/AEVUM.md`](./docs/AEVUM.md#faucets)).

Deployment history and the working verification command live in [`docs/DEPLOYMENTS.md`](./docs/DEPLOYMENTS.md). Source verification on the QDay explorer does work — it is Blockscout, it needs no real API key, and Foundry's default verifier is the wrong one for chain 44005. The exact invocation is in that file.

## Aevum features used

| Aevum / QDay feature | How Fiducia uses it |
|---|---|
| **tUSD8** (`0x4565…3483`, ERC-20, 6 decimals) | The escrowed asset. Decimals are read live by `pnpm check:network` and pinned in `AevumConstants.sol`, `packages/aevum-sdk/src/tokens.ts` and the test mock, so the 10^12 class of bug has one source of truth. |
| **tQDAY** (native, 18 decimals) | Gas. Treated as a balance separate from the money throughout — `humanizeTxError` has a dedicated branch that tells a user "not enough tQDAY to cover network fees" and points at the faucet. |
| **JSON-RPC over HTTPS** (`rpc-test.qday.info`) | Every read and write. The SDK client retries three times with a 20 s timeout, because a public testnet RPC drops the occasional request and an unretried read renders as a blank number. |
| **No `eth_subscribe`** | The chain definition deliberately carries no `webSocket` entry, so viem cannot silently prefer a dead transport. Watching is polling at a 2 s interval. |
| **`eth_getLogs`, 1000-block ceiling** | Log reads are chunked. Omitting the block bounds returns an empty array with no error on this node, so bounds are always explicit. |
| **cdk-erigon validium, `evm_version = "paris"`** | Classic `ReentrancyGuard` rather than the transient-storage variant; `TLOAD` is rejected by the node and we verified it. `paris` is belt-and-braces for the prover path, not a workaround for PUSH0 — PUSH0 executes fine. |
| **Blockscout explorer** (`explorer-test.qday.info`) | Every mutating action in the UI renders an `explorer.tx(hash)` link, built in one place in the SDK. |
| **EIP-1559 / type-2 transactions** | Supported and in the majority on chain, so the client estimates fees rather than hardcoding legacy pricing. |

Measurements and the reasoning behind each row are in [`docs/AEVUM.md`](./docs/AEVUM.md).

## Repository layout

| Path | Contents |
|---|---|
| `contracts/src/PreAuthVault.sol` | The vault. 8,974 bytes of runtime code, no owner. |
| `contracts/src/interfaces/IPreAuthVault.sol` | The interface alone — 18 functions, 8 events, 22 errors — so another implementation can target it without importing the vault. The compiled ABI reports 20 functions; the extra two are getters for the public `asset` and `MAX_HOLD_DURATION` members. |
| `contracts/test/` | Scenario tests written to be read, the exhaustive revert matrix, the fuzz suite and the stateful invariants, plus mocks (`MockTUSD8`, `MockFeeToken`, a fee-on-transfer token and a reentrant one). |
| `contracts/script/` | `Deploy` with four preflight assertions that run before broadcasting, `SeedDemo`, and `SweepExpired` — which doubles as the proof that `reclaim` is permissionless when run from an unrelated address. |
| `packages/aevum-sdk/` | **Reusable MIT SDK for Aevum**: chain definition, tUSD8 helpers, `waitForReceiptResilient`, `humanizeTxError`, bounded log reading, the vault ABI checked against the compiled artifact. Standalone — depends only on viem. |
| `agent/` | The deterministic capture worker. Pure rule evaluation in `mandate.ts`, the only wallet-touching code in `vault.ts`, and a keeper mode that needs no mandate at all. Dry run is the default. |
| `mcp/` | The vault as agent tools over MCP. Read-only by default; the write path returns unsigned transactions. |
| `proof/mandate/` | The guardrail run's exact stdout and a structured result. Committed, because an artifact outlives a demo URL. |
| `app/` | Next.js 15 + wagmi/RainbowKit. Merchant console, payer view, and a read-only view that needs no wallet. |
| `scripts/check-network.ts` | The preflight. Asserts the chain facts this project is built on and exits non-zero if any changed. |
| `llms.txt` | Machine-readable contract reference, including the per-method revert matrix. |
| `docs/` | Spec, architecture, verified Aevum reference, friction log, demo script, submission mapping, deployments. |

## Limitations

Stated up front, because testnet is not mainnet.

- **Testnet only, and nothing is audited.** The vault is deployed and source-verified on Aevum testnet with seven seeded holds you can read, but tUSD8 is a test token with no value and there is no economic security behind any of this. Do not put value behind it. No part of this has been through an audit, and the Commerce Payments Protocol cited under [Prior work](#prior-work) has been through six.
- **The hosted app connects injected wallets only.** [fiducia-aevum.vercel.app](https://fiducia-aevum.vercel.app) reads the live vault with no wallet at all, and MetaMask, Rabby or Brave on chain 44005 can act on it. There is no WalletConnect project id behind it, so the QR path for mobile wallets is absent — deliberately, because a placeholder id makes every page view fire a failing relay request and two console errors read worse than one missing button. It is also a preview deployment rather than a production one, for the same reason: the build's own environment gate requires every variable to be explicit in production, and that one is not set. The path that needs nothing from us remains `forge test -vv` and the `cast call` commands under [Testnet deployment](#testnet-deployment).
- **The escrowed asset has an owner, and we do not.** tUSD8 is a Circle FiatToken-family contract behind an upgradeable proxy: the implementation at the proxy's storage slot is `0xD6bE708F41b07b2F4A7B48889b8e16626e317597`, `owner()` and `blacklister()` are both `0x94ef5dB164e7BBf4149e298c5588C035Ea8E9C05`, and `version()` reports `2`. We verified `paused()` is false today. The consequence is real and sits in the asset rather than in our contract: if the merchant is blacklisted a capture reverts; if the payer is blacklisted the refund path reverts and the hold cannot unwind; if the token is paused every path reverts. The vault holds no admin powers of its own and therefore has no lever to route around any of this. Designing for a blacklistable escrowed asset — a per-hold alternative payout path, or a non-reverting failure mode — is listed in the roadmap, not claimed as done.
- **`eth_getLogs` reaches back 1000 blocks per request**, which at roughly one-second blocks is about 18 minutes of history. Any indexing beyond that window has to be chunked, and omitting the bounds silently returns an empty result rather than an error.
- **No public WebSocket.** There is no push path for a UI; server-side filters (`eth_newFilter`) work for the live tail, but they are per-node and expire on idle.
- **A merchant that never captures costs the payer time, not money.** Funds are escrowed and therefore idle until capture, void or expiry. That is the trade the design makes for a real guarantee, bounded by the 30-day maximum and the permissionless reclaim.
- **One vault, one token.** The primitive is token-agnostic but the deployment is not; fee-on-transfer tokens are *measured* rather than assumed, but only tUSD8 is tested against.
- **No dispute path.** A capture inside the authorized amount is final. Marketplaces need arbitration; that is roadmap.
- **Tests use a mock token.** The mock matches tUSD8's 6 decimals but not its blacklist or pause behaviour.

## Roadmap

1. **The app, on a production deploy.** It is hosted and working at [fiducia-aevum.vercel.app](https://fiducia-aevum.vercel.app); promoting it from preview to production needs a WalletConnect project id, which is also what turns the mobile QR path back on.
2. **The deterministic capture agent**, with the dry-run mode described above as its default.
3. **Gasless authorize.** tUSD8 exposes both EIP-2612 `permit` and EIP-3009 `transferWithAuthorization` — we confirmed `nonces` and `authorizationState` respond on the live token — so a payer could sign once instead of approve-then-authorize.
4. **Survive a blacklistable asset.** A per-hold fallback payout path so a blacklisted counterparty degrades one hold rather than stranding it.
5. **ERC-4337 smart accounts for the agent**, turning vault-local mandates into session keys, if and when Aevum publishes a canonical EntryPoint.
6. **Multi-token holds, merchant-side settlement batching, and an optional per-hold arbitrator.**
7. **An audit** before any deployment that holds real value, ahead of the mainnet launch QDay has signalled for February.

## License

[MIT](./LICENSE). The SDK in `packages/aevum-sdk` is deliberately decoupled from this app — take it.

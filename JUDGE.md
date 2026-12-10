# For judges

**Fiducia adds the two card-rail operations stablecoins never had — an
authorization that actually escrows, and a capture that can take part of it —
to tUSD8 on the Aevum testnet, with the delegated-capture policy enforced inside
the same contract that moves the money.**

| | |
|---|---|
| **Demo, 3 minutes** | **[youtube.com/watch?v=OaDPMUO9f0o](https://www.youtube.com/watch?v=OaDPMUO9f0o)** — every frame is the real app or real `forge` output, nothing re-enacted |
| **Live app** | **[fiducia-aevum.vercel.app](https://fiducia-aevum.vercel.app)** — reads the vault with no wallet; connect one on chain 44005 to act |
| **Vault, source-verified** | [`0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369`](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369) · chain 44005 |
| **Read the whole contract in one file** | [`llms.txt`](./llms.txt) — every method, every named revert, machine-readable |
| **The full argument** | [`README.md`](./README.md) |
| **Nine mandate boundaries, as real reverted transactions** | [`proof/mandate/table.txt`](./proof/mandate/table.txt) |

This page exists so you can **check** the claims rather than take them. Every
number below is asserted by a command in this repository, and `pnpm verify`
re-checks all of them against the live chain in about ten seconds.

---

## 1. Ninety seconds, nothing installed

Three facts, each from a public endpoint, no key and no wallet:

**The vault is real and source-verified.** Open the
[explorer page](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369)
and click the Contract tab — the Solidity is there, matching this repository.

**It is solvent, in whatever block you read it in.**

```bash
cast call 0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369 \
  'solvency()(uint256,uint256,bool)' --rpc-url https://rpc-test.qday.info
```

Returns `balance, owed, isSolvent`. The third value must be `true`, and for this
vault the first two are always *equal*: it never lends out what it holds.

**Nothing is created or lost across its whole history.**

```bash
cast call 0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369 \
  'stats()((uint64,uint64,uint64,uint64,uint128,uint128,uint128,uint128))' \
  --rpc-url https://rpc-test.qday.info
```

Four counters, then four amounts: authorized, captured, returned, agent-captured.
`totalAuthorized == totalCaptured + totalReturned + totalHeld` in every block.
If it ever does not, the contract is broken and this repository is wrong.

**A refusal you can open.** Every boundary the agent mandate enforces was
attempted on the live chain, and seven of them reverted with the error they
advertised — transaction hashes and explorer links in
[`proof/mandate/table.txt`](./proof/mandate/table.txt). A row that reverts with
the *wrong* error fails the run, so "blocked" means blocked for the stated
reason rather than blocked by accident.

---

## 2. Ten minutes, cloned

```bash
git clone --recurse-submodules <this-repo> && cd Aevum-Builder-Challenge-1
pnpm install                 # before any forge command: OZ resolves from node_modules
pnpm --filter @aevum/sdk build
```

Then, in rising order of what they prove:

| Command | What you should see | Needs |
|---|---|---|
| `pnpm verify` | every headline number in this repo asserted against the live chain, pass/fail, non-zero exit on any mismatch | network only |
| `forge test -vv` | `240 tests passed, 0 failed`, and nine of them print the money as English | nothing |
| `pnpm check:network` | chain `44005`, `tUSD8.decimals() == 6`, live supply — asserted, not quoted | network only |
| `pnpm demo:mandate` | the nine-boundary guardrail run, re-executed against the live vault | a funded key |
| `pnpm dev` | the app at `localhost:3000` — same thing as the hosted one, against the same vault | network only to read |

`forge test -vv` is the fastest way to judge the primitive, because the scenario
suite prints what happened in plain language:

```
alice checks in: 200.00 held by the hotel until checkout, her spendable balance is now 800.00
checkout: hotel captured 140.00, alice got 60.00 back, her balance is 860.00
pump authorized 80.00, dispensed 47.35, released 32.65
hold expired unclaimed: passerby triggered the release, alice is back to 1000.00, passerby got 0.00
after 3 holds, 2 captures, 1 void, 1 top-up and 1 reclaim: vault balance 0.00, owed 0.00
```

and one test prints an aligned table of every way a delegated capture can be
refused, each with its own named error:

```
ALLOWED    45.00  inside both caps          -> captured, spent 45.00 of 150.00
BLOCKED    90.00  over per-capture cap      -> revert ExceedsPerCaptureCap(90.00, 60.00)
BLOCKED    60.00  over cumulative cap       -> revert ExceedsTotalCap(165.00, 150.00)
BLOCKED    10.00  caller holds no mandate   -> revert NotAuthorizedToCapture
BLOCKED     void  agent is capture-only     -> revert NotMerchant
BLOCKED     0.01  close would dump the rest -> revert AgentMayNotClose
BLOCKED     5.00  after revocation          -> revert MandateIsRevoked
```

---

## 3. The seven criteria, and what answers each

Weights are the challenge page's. The right-hand column is the artifact, not a
restatement of the claim.

| | Criterion | Where it is earned |
|---:|---|---|
| **20** | Innovation & originality | The hold lifecycle — `authorize` / `capture` / `void`, with **partial capture** — is what no other submission in this field builds. Read §4 before scoring this: the state machine is **not** novel in the wider ecosystem and [`README.md` → Prior work](./README.md#prior-work) says so in detail. What is unclaimed elsewhere is the combination: the mandate as a hold-state invariant inside the escrow, permissionless release after expiry, and none of it existing on Aevum. |
| **15** | UX & presentation | [**fiducia-aevum.vercel.app**](https://fiducia-aevum.vercel.app) — payer and merchant consoles over the live vault, hosted, no wallet needed to read. Every action shows idle → signing → pending → confirmed with a clickable explorer link, and every refusal is rendered from its named revert into a sentence (`humanizeTxError`), so a user is told *which rule* stopped them. Disabled buttons carry their reason — "Only 0.18 tUSD8 is left on this hold, but the capture asks for 0.42", not a greyed-out box. |
| **15** | Technical quality & integration | 240 tests: unit, adversarial, 10 fuzz properties at 256 runs, 14 stateful invariants. **100 % of lines, statements, branches and functions** on the vault (`forge coverage`: 159/159, 184/184, 40/40, 25/25). `paris` EVM target for the CDK node, chunked `eth_getLogs` with explicit bounds, receipt handling that distinguishes *unknown* from *failed*. Plus [`packages/aevum-sdk`](./packages/aevum-sdk) and a 14-tool [MCP server](./mcp/README.md). |
| **15** | Real-world utility | The gap is measured, not asserted: Visa moved $17T across 329B transactions on three operations; stablecoins moved $28T on one. Visa's own framework gives a lodging authorization 30 days to clear. Sources are linked in [`README.md` → The problem](./README.md#the-problem). The target users are named — hotels, fuel, marketplaces, agent budgets — and each maps to a scenario test. |
| **15** | Safety, trust & controls | **Zero admin functions over funds** in 8,974 bytes: no owner, no pause, no upgrade, no sweep. Money can only ever reach a hold's recorded `payer` or `merchant`. 22 named reverts across 20 external functions, all published in [`llms.txt`](./llms.txt). Mandates are capped per-capture, capped cumulatively, hard-expiring and instantly revocable — checked in the one code path that moves money. The agent is a deterministic worker with no model in the loop, so there is no prompt-injection surface to defend; we say that rather than claim a resistance we never built. |
| **10** | Demo, clear & structured | A [3-minute narrated demo](https://www.youtube.com/watch?v=OaDPMUO9f0o). Every frame is the real app driven against chain 44005 — including a live `authorize` of 0.60 tUSD8 and the partial `capture` of 0.42 that followed it, hold #23, both openable on the explorer — or real `forge` output. Nothing is mocked or re-enacted. [`docs/DEMO-SCRIPT.md`](./docs/DEMO-SCRIPT.md) is the written walkthrough, with 17 transactions each checked with `cast receipt` before being written down. |
| **10** | Documentation | [`README.md`](./README.md) (problem → prior art → runnable steps → limitations), [`llms.txt`](./llms.txt) (machine-readable, full per-method revert matrix), [`docs/SPEC-PREAUTH.md`](./docs/SPEC-PREAUTH.md) (state machine, storage layout, six numbered invariants — **written before the code**), [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md), [`docs/AEVUM.md`](./docs/AEVUM.md), [`docs/DEPLOYMENTS.md`](./docs/DEPLOYMENTS.md). |

---

## 4. The two things most worth your scepticism

**The hold state machine is not novel, and we say so first.** Coinbase and Base
shipped the [Commerce Payments Protocol](https://github.com/base/commerce-payments)
in March 2025 — MIT, six audits, live on Base mainnet, with `authorize`,
`capture`, `void`, `reclaim`, partial captures and an authorization expiry. If
you need a production authorize-and-capture escrow today, use that one. An
earlier draft of our own [`docs/IDEAS.md`](./docs/IDEAS.md) drew a wider
originality conclusion than its evidence supported; the correction is at the top
of that file rather than quietly deleted. What is actually different here is
argued point by point in [README → Prior work](./README.md#prior-work), and the
sharpest of those points is this one:

**An agent that may capture must not be able to close.** `captureAndClose`
returns the whole un-captured remainder, so an agent permitted to call it could
destroy a large authorization with a one-cent capture — no money reaching the
agent, the merchant losing the hold, and the damage scaling with the merchant's
open holds instead of with the mandate's cap. We shipped that bug, the unit
suite caught it, and the fix has its own test (`AgentMayNotClose`) because a
value-conservation invariant cannot see it.

**The invariants have failed on purpose.** Seven bugs were injected one at a
time — a skipped `totalHeld` decrement, a dropped cap check, a `reclaim` paying
the caller instead of the payer — and each was caught, with the failing
assertion recorded. A suite that has never failed is not evidence that it works.

---

## 5. What this is not

- **Testnet only.** Chain 44005, tUSD8 is a test token with no value. Nothing is
  deployed to any mainnet and `Deploy.s.sol` refuses to broadcast off 44005.
- **Unaudited.** No audit, no bug bounty, no formal verification of the
  implementation. The specification is written down; the bytecode is not proven
  against it.
- **The hosted app has no WalletConnect project id**, so the QR path for mobile
  wallets is off and only injected wallets (MetaMask, Rabby, Brave) connect.
  That is a deliberate absence rather than a broken feature: a placeholder id
  makes every page view fire a failing request to the WalletConnect relay, and
  two console errors on a page that works read worse than one missing button.
  Everything the app reads is also readable from the explorer and from the
  `cast call` commands above, so nothing here is only visible through a UI you
  would have to trust.
- **`MAX_HOLD_DURATION` is 30 days**, matching the longest Visa estimated
  authorization. There is no indefinite lock, and no way to extend one past it.
- Full list, including the ones that would matter at scale:
  [`README.md` → Limitations](./README.md#limitations).

---

## 6. Where things are

```
contracts/src/PreAuthVault.sol        the whole primitive, 8,974 bytes runtime
contracts/src/interfaces/             22 named errors, one per refusal
contracts/test/                       240 tests; .invariant.t.sol holds the 14
docs/SPEC-PREAUTH.md                  the spec, written before the contract
llms.txt                              the contract for a machine, in one file
packages/aevum-sdk/                   reusable MIT toolkit for Aevum
mcp/                                  14-tool MCP server over the vault
agent/                                the deterministic capture worker
app/                                  payer and merchant consoles
proof/mandate/                        the guardrail run, committed verbatim
docs/FRICTION-LOG.md                  nine frictions reported back to QDay
```

Built for [Aevum Builder Challenge #1](https://qday.io/builder-challenge).
MIT licensed.

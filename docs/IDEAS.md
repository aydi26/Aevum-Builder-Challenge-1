# Idea selection — landscape scan + shortlist

> ## ⚠ CORRECTION (27 Nov 2026) — the originality claim below was wrong
>
> **What the scan actually covered.** The 20 Nov scan enumerated *other Aevum
> Builder Challenge #1 repositories* and nothing else. That is stated in the
> heading below ("scan of public Challenge #1 repos") but the conclusion drawn
> from it was not scoped to match: option A says "nothing in the scan does
> auth/capture/void", and the recommendation then reads as a claim about the
> wider ecosystem. It was never evidence about the wider ecosystem.
>
> **What the scan therefore missed.** Coinbase and Base shipped the
> [Commerce Payments Protocol](https://github.com/base/commerce-payments) in
> March 2025: MIT licensed, six audit reports in its `audits/` directory (three
> Coinbase Protocol Security, three Cantina/Spearbit), live on Base mainnet. Its
> `AuthCaptureEscrow` has `authorize`, `capture`, `charge`, `void`, `reclaim` and
> `refund`, supports partial captures, and carries an `authorizationExpiry` after
> which the payer reclaims. Scoped, capped, revocable agent spend authority is
> likewise established prior art —
> [ERC-7715](https://eips.ethereum.org/EIPS/eip-7715) wallet execution
> permissions, [Base Account Spend Permissions](https://docs.base.org/base-account/improve-ux/spend-permissions),
> with [ERC-3009](https://eips.ethereum.org/EIPS/eip-3009) as the signed-
> authorization primitive underneath. And
> [HoldSpec](https://arxiv.org/abs/2610.14419) (arXiv:2610.14419, Oct 2026) has
> already modelled the card/PSP hold lifecycle in TLA+.
>
> A judge who knows this space would find all of it in a minute, so the claim is
> corrected here rather than quietly deleted.
>
> **The corrected claim.** The hold *state machine* is not novel. What is
> defensible is (1) the mandate enforced as hold-state invariants inside the same
> contract — per-capture cap, cumulative cap, hard expiry, instant revocation —
> where the Commerce Payments Protocol carries only a per-payment `maxAmount` and
> ERC-7715 / Spend Permissions put policy in a separate contract composed by a
> trusted operator; (2) a different authority model — in `AuthCaptureEscrow`,
> `authorize`, `capture` and `void` are each `onlySender(paymentInfo.operator)`
> and `reclaim` is `onlySender(paymentInfo.payer)`, whereas Fiducia has no operator
> role at all, the merchant voids, and `reclaim` after expiry is permissionless so
> a lost payer key cannot strand a hold; (3) a deterministic worker rather than a
> trusted operator EOA; (4) a written state machine, storage layout, invariant set
> and full revert matrix produced before the code — the gap HoldSpec names, filled
> for an on-chain escrow; and (5) none of it existing on Aevum, which is what
> makes the deployment and `packages/aevum-sdk` a real ecosystem contribution.
>
> Note one thing we must *not* claim: barring capture at and after expiry is not a
> differentiator. The Commerce Payments Protocol reverts `AfterAuthorizationExpiry`
> on exactly the same condition. Convergence, not novelty.
>
> **What the re-scan of the challenge field did confirm (27 Nov).** Across the
> identifiable Challenge #1 repositories, **none implements authorize / capture /
> void**; every `captur*` match was a false positive (screen capture for a demo
> video, or a PayPal sandbox), every `void*` match meant "cancel an unpaid
> invoice", and `pre-?auth*` matched one repository where it means an allowance
> ceiling rather than an escrowed per-transaction hold. **Partial capture appears
> nowhere.** Three submissions reach for the card-rail analogy as motivation and
> none builds the primitive.
>
> **But the agent-mandate cluster is the most crowded in the field** — 25+
> repositories, several with deployed contracts, large test suites, SDKs and UIs —
> and per-capture cap, cumulative cap, expiry and instant revocation is what
> almost all of them built. Invoice / escrow / paylink is comparably crowded
> (~25), Confirmation of Payee ~8, streaming/payroll ~5.
>
> ---
>
> ### Re-scanned 9 December 2026, on a much wider sample
>
> The 27 Nov pass looked at the repositories we happened to know about. This one
> enumerated the field through the GitHub search API instead — every repository
> that names the challenge, created inside the build window — and pulled each
> README down to classify it. **329 repositories**, of which **317** mention
> `tUSD8` or chain `44005` in their own words, so the sample is the real field
> rather than a convenience sample.
>
> | Theme | Repositories |
> |---|---:|
> | Agent spend mandates / budgets | 166 |
> | Invoices, receipts, pay links | 109 |
> | Escrow / milestones | 78 |
> | Confirmation of Payee | 61 |
> | Subscriptions, streaming, payroll | 18 |
> | Post-quantum / ZK | 14 |
>
> Searching all 329 READMEs for the primitive — `function capture`,
> `captureAndClose`, `partial capture`, `authoriz(e|ation) hold`, `pre-?authoriz`
> — returns **exactly one repository: this one.** The 27 Nov conclusion survives
> a sample five times larger and two weeks later, and the shape of the field is
> unchanged: the mandate cluster is now demonstrably the most crowded thing in
> the challenge, at roughly half of all entries.
>
> What this still is not: evidence about the wider ecosystem. The correction at
> the top of this file stands, and the Commerce Payments Protocol remains the
> prior art that matters.
>
> **Consequence for the pitch.** Lead with the hold lifecycle: an escrowed hold, a
> mandatory expiry, partial capture, and void / close / expiry returning every
> un-captured unit. Present the mandate as the safety control governing *who may
> capture a hold*, not as the headline — as a headline it reads as crowd-following
> against 25 competitors, and as a control it answers the safety criterion
> cleanly. The two halves are not in tension and should be stated together: within
> this challenge the hold lifecycle is unclaimed, and in the wider ecosystem the
> Commerce Payments Protocol already ships an audited authorize-and-capture escrow
> on Base. See `README.md` → "Prior work".

> ## ✅ DECIDED (20 Nov): **Option A — Auth / Capture / Void**, shipped as **Fiducia**,
> with option C (scoped agent mandates) as the permission layer underneath, and a
> **deterministic** agent performing autonomous captures inside its mandate.
> Frontend: Next.js + wagmi/RainbowKit.
>
> The rest of this document is kept as the rationale — it is the answer to
> "why this and not the obvious thing", which is exactly what criterion 4 asks.


Judging criterion 4 is explicit: *"A distinct, non-derivative approach that goes
beyond standard templates, **sample tracks**, and **existing hackathon
submissions**."* So the official track list is a map of what **not** to build
plainly.

## What is already crowded (scan of public Challenge #1 repos, 20 Nov)

Public GitHub repos already tagged for this challenge cluster hard:

| Cluster | Examples seen |
|---|---|
| Invoices / billing | `aevum-invoices`, `aevum-bill`, `qday-aevum-checkout` |
| Pay-links | `aevum-paylink` ×2, `PayLink` |
| Streaming / payroll | `aevum-tusd8-paystream`, `QDay-Stream-Opencode` |
| Confirmation of payee | `aevum-payshield`, `payeeguard` |
| Escrow | `agent-escrow`, `leash` |
| Machine-payable data | `autotasker-hub-aevum` |

**Conclusion:** a straight invoice app, pay-link, or streaming payroll will be
judged against 3–5 near-identical submissions. We need a payments *primitive*
that doesn't exist yet in crypto rails, not a wrapper around `transfer()`.

---

## Shortlist

Scored 1–5 against the criteria that actually separate submissions:
**(4)** innovation, **(5)** platform/technical depth, **(6)** real-world utility,
**(7)** safety & controls, **(8)** ecosystem reuse. Plus 21-day feasibility.

### A. Auth / Capture / Void — the card-rail primitive crypto lacks ⭐ recommended

Every card payment is really three steps: **authorize** a hold, **capture**
(maybe partially, maybe days later), or **void**. Stablecoin rails only have
"irreversible push". That mismatch is the #1 reason merchants can't swap cards
for crypto: no hotel holds, no pre-auth at the pump, no partial capture after a
refund, no auto-expiry of an uncaptured hold.

Build: a `PreAuthVault` for tUSD8 — `authorize(payer, merchant, amount, expiry)`
→ `capture(id, amount ≤ held)` / `void(id)` / auto-release after expiry, plus
partial capture, incremental auth, and a merchant dashboard.

- Innovation **5** — nothing in the scan does auth/capture/void.
- Technical **5** — real state machine, real edge cases (partial capture, expiry races, double capture), fuzzable.
- Utility **5** — maps 1:1 onto an existing merchant workflow judges recognise instantly.
- Safety **5** — holds are capped and expire by construction; payer can see and reclaim.
- Ecosystem **5** — ships as a reusable standard + SDK other builders adopt.
- Feasibility: **good.** Core contract is ~200 lines, the demo is visual and crisp.

> The "Innovation **5**" line above is the claim corrected at the top of this
> file. "Nothing in the scan does auth/capture/void" was true of the scan and
> false of the ecosystem, because the scan only looked at Challenge #1
> repositories. Read the correction block before quoting this score anywhere.

### B. HTTP 402 metered billing for machine-to-machine APIs

An API replies `402 Payment Required` with a price quote; an agent pays tUSD8
per call and gets a capability token. Ships as express/Next middleware + client
SDK + a live metered demo API.

- Innovation **4**, Technical **4**, Utility **4**, Safety **4**, Ecosystem **5**.
- Directly on QDay's "agent-ready payments / machine-driven commerce" thesis.
- Risk: `autotasker-hub-aevum` is adjacent; needs sharper framing to not collide.

### C. Scoped agent mandates — a spend-policy control plane

A smart account where an AI agent holds a **scoped session key**: per-tx cap,
rolling-window cap, payee allowlist, category limits, hard expiry, one-click
revocation, and a simulate-before-approve step.

- Innovation **3** (the pattern is well known off-Aevum), Safety **5**, Ecosystem **5**.
- **This is not really a competing idea — it's the permission layer A or B should sit on.** Best used as the second half of whichever we pick.

### D. Pull-based direct debit mandates (SEPA-style)

Payer signs one EIP-712 mandate; merchant *pulls* on schedule within caps;
payer revokes unilaterally. Different from streaming (push, continuous).

- Innovation **4**, Utility **5**, Safety **5**. Solid, slightly less visual to demo.

### E. Reversible payments with a dispute window

Funds land in a time-boxed holding state; either side can dispute into
arbitration before settlement.

- Innovation **3** — too close to the crowded escrow cluster. **Not recommended.**

---

## Recommendation

**A (Auth/Capture/Void) as the product, C (scoped mandates) as the permission
layer underneath it**, with an agent that performs captures autonomously inside
its mandate.

That single combination hits every separating criterion:
a genuinely novel primitive (4), a real state machine with hard edge cases (5),
a workflow merchants already run (6), caps + expiry + revocation by construction (7),
and a reusable SDK + contract standard for the ecosystem (8).

Demo narrative in one line: *"A hotel holds $200 of your tUSD8, charges $140 at
checkout, and the rest returns to you automatically — and the agent that did it
could never have taken more than its mandate allowed."*

# Idea selection — landscape scan + shortlist

> ## ✅ DECIDED (20 Nov): **Option A — Auth / Capture / Void**, shipped as **Hold8**,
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

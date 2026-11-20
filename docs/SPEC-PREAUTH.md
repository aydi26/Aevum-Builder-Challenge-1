# Hold8 — PreAuthVault specification

The design to build against. Review this before any Solidity gets written;
changing a state machine is cheap here and expensive later.

## The gap we're closing

Every card payment is three operations, not one:

| Card rail | What it does | Stablecoin equivalent today |
|---|---|---|
| **Authorization** | Reserve funds without taking them | — nothing |
| **Capture** | Take some or all of the reserved amount, later | — nothing |
| **Void / reversal** | Release the reservation | — nothing |
| Settlement | Move the money | `transfer()` |

Stablecoin rails only implement the last row. That is why a hotel can't take a
crypto deposit, a fuel pump can't pre-authorize, a marketplace can't hold a
buyer's funds while a seller confirms, and an agent can't be given a budget it
might not fully spend. `approve()` is not a hold: an allowance doesn't stop the
payer spending the same balance elsewhere a second later.

**Hold8 adds authorize / capture / void to tUSD8.**

## Core decision: escrow, not allowance

A hold must actually guarantee the funds, so `authorize()` **moves tUSD8 into
the vault**. The alternative — tracking an `approve()` allowance — is cheaper
but is not a hold: the payer can drain the balance and the "hold" evaporates at
capture time, which is precisely the failure mode merchants need removed.

The cost of escrowing is that the payer's funds are idle while held. We bound
that with mandatory expiry and permissionless reclaim (below), so funds can
never be stranded.

## State machine

```mermaid
stateDiagram-v2
    [*] --> Active: authorize(merchant, amount, expiry)
    Active --> Active: capture(id, partial) ·· increaseAuthorization(id, extra)
    Active --> Captured: capture(id, remaining) / captureAndClose
    Active --> Voided: void(id) — merchant releases
    Active --> Reclaimed: reclaim(id) — after expiry, permissionless
    Captured --> [*]
    Voided --> [*]
    Reclaimed --> [*]
```

`Active` is the only mutable state. Everything else is terminal — no hold can be
resurrected, which keeps the audit trail honest.

## Storage

```solidity
enum HoldState { None, Active, Captured, Voided, Reclaimed }

struct Hold {
    address payer;        // who put the funds up
    address merchant;     // who may capture
    uint128 amount;       // total authorized (grows with incremental auth)
    uint128 captured;     // cumulative captured, <= amount
    uint64  expiry;       // unix seconds; after this, anyone can reclaim to payer
    HoldState state;
}
```

tUSD8 has 6 decimals and a ~3.2M supply, so `uint128` is enormous headroom
while keeping `amount`/`captured` in one slot and `expiry`/`state` in another.

## External interface

| Function | Caller | Effect |
|---|---|---|
| `authorize(merchant, amount, expiry) → id` | payer | pulls `amount` tUSD8 into the vault, opens an `Active` hold |
| `increaseAuthorization(id, extra)` | payer | incremental auth — pulls more in (the hotel adds a night) |
| `capture(id, amount)` | merchant **or** mandated agent | pays `amount` to merchant; hold stays `Active` if a remainder exists |
| `captureAndClose(id, amount)` | merchant or agent | capture, then return the remainder to the payer in the same tx |
| `void(id)` | merchant | returns the full remainder to the payer, closes the hold |
| `reclaim(id)` | **anyone**, after `expiry` | returns the remainder to the payer |
| `grantMandate(agent, perCaptureCap, totalCap, expiry)` | merchant | lets an agent capture on the merchant's holds, within caps |
| `revokeMandate(agent)` | merchant | immediate, unconditional kill switch |

### Why `reclaim` is permissionless

If only the payer could reclaim, a payer who lost their key would have funds
frozen until the merchant felt like voiding. Letting anyone trigger the
release — with funds going **only** to the recorded payer — means an expired
hold always unwinds, and we can run the agent as a keeper that sweeps expired
holds. This is the "funds return on their own" line in the demo.

## Agent mandates (the permission layer)

```solidity
struct Mandate {
    uint128 perCaptureCap;  // max single capture
    uint128 totalCap;       // cumulative ceiling for the mandate's lifetime
    uint128 spent;          // cumulative captured under this mandate
    uint64  expiry;         // hard stop
    bool    revoked;        // instant kill, independent of expiry
}
```

A capture by an agent must satisfy **all** of: not revoked, `block.timestamp <
expiry`, `amount <= perCaptureCap`, `spent + amount <= totalCap`, and every
normal hold rule. Least privilege by construction: an agent can only ever move
money *from a hold its merchant already owns* *to that merchant* — it can never
choose a destination, open a hold, or void one.

That last sentence is the answer to "what if the agent key leaks", and it should
be said out loud in the demo.

## Invariants (assert these as tests, not comments)

1. `captured <= amount` for every hold, always.
2. `vault tUSD8 balance >= Σ (amount − captured)` over all `Active` holds. The
   vault never lends out, rehypothecates, or holds less than it owes.
3. A hold in a terminal state can never change again.
4. Funds leaving a hold go **only** to its recorded `payer` or `merchant`. No
   third address is reachable, including the deployer's.
5. `Σ` of all payouts for a hold == `amount` put in. Nothing is created or lost.
6. `mandate.spent` is monotonically non-decreasing and never exceeds `totalCap`.

## Safety parameters

- **Mandatory expiry.** `authorize` rejects an expiry in the past, and one
  further out than `MAX_HOLD_DURATION` (30 days). No indefinite locks.
- **No admin over funds.** There is no owner function that can move, pause, or
  redirect a hold. Say this explicitly in the README — "user sovereignty" is a
  scored line and most submissions quietly keep an owner backdoor.
- **Classic `ReentrancyGuard`**, not `ReentrancyGuardTransient` — the chain is
  Polygon-CDK-family and we compile for `paris`, so `TSTORE` is off the table.
- **`SafeERC20`** for every transfer.
- Effects ordered state-change-then-transfer throughout.
- Captures of `0` revert rather than emitting a meaningless event.

## Test matrix

Happy paths:
- authorize → full capture
- authorize → partial capture → partial capture → close
- authorize → increaseAuthorization → capture
- authorize → void → payer whole again
- authorize → expiry passes → reclaim by a third party → payer whole again
- agent capture inside mandate

Reverts:
- capture by a stranger; capture by a revoked agent; capture after mandate expiry
- capture over `perCaptureCap`; capture pushing past `totalCap`
- capture more than the remaining amount; capture on a terminal hold
- double void; void by the payer; void after capture closed the hold
- reclaim before expiry; reclaim twice
- authorize with expiry in the past, or beyond `MAX_HOLD_DURATION`
- authorize with zero amount; authorize without sufficient allowance/balance
- increaseAuthorization by someone other than the payer

Fuzz / invariant:
- fuzz `(amount, captureSequence[], expiry)` → assert invariants 1, 2 and 5
- invariant test over a random action sequence → vault solvency never breaks
- fuzz mandate caps against random capture sequences → `spent <= totalCap`

## Deliberately out of scope for the hackathon

Worth naming in the README as roadmap rather than pretending they're done:
multi-token support, a dispute/arbitration path, gasless `permit`-based
authorize, ERC-4337 smart-account integration, and merchant-side settlement
batching. Each is a real mainnet requirement; none is needed to prove the
primitive works.

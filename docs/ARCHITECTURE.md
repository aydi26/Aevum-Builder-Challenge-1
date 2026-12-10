# Architecture

> Judging criterion 3 asks for "architectural flowcharts". These diagrams are
> Mermaid, so they render natively on GitHub — keep them in sync with the code.

## System overview

```mermaid
flowchart LR
    subgraph Client
        UI["app/ — Next.js 15 + wagmi/RainbowKit<br/>merchant console · payer view"]
        AGENT["agent/ — deterministic worker<br/>captures + sweeps expired holds"]
    end

    subgraph Shared
        SDK["packages/aevum-sdk<br/>chain · tUSD8 · receipts · errors"]
    end

    subgraph Chain["Aevum testnet · chain 44005"]
        VAULT["PreAuthVault<br/>holds + scoped mandates"]
        TUSD8["tUSD8<br/>ERC-20 · 6 decimals"]
        EXP["explorer-test.qday.info"]
    end

    UI --> SDK
    AGENT --> SDK
    SDK -- "HTTPS JSON-RPC (no WS)" --> VAULT
    VAULT -- "transferFrom / transfer" --> TUSD8
    SDK -. "tx links" .-> EXP
```

## Core workflow — authorize, capture, release

```mermaid
sequenceDiagram
    autonumber
    actor Payer
    participant UI as Next.js UI
    participant SDK as @aevum/sdk
    participant V as PreAuthVault
    participant T as tUSD8
    actor Merchant

    Payer->>UI: "hold $200 for Hotel X, 72h"
    UI->>SDK: simulate authorize()
    SDK-->>UI: gas estimate + decoded preview
    UI->>Payer: approval screen — amount, counterparty, expiry
    Payer-->>UI: sign approve(vault, 200.00)
    Payer-->>UI: sign authorize(merchant, 200.00, expiry)
    SDK->>V: authorize(...)
    V->>T: transferFrom(payer, vault, 200.00)
    V-->>SDK: HoldAuthorized(id, ...)
    SDK->>SDK: waitForReceiptResilient (polling, retries)
    SDK-->>UI: confirmed + explorer link

    Note over Payer,V: funds are really escrowed — not an allowance

    Merchant->>V: capture(id, 140.00)
    V->>T: transfer(merchant, 140.00)
    V->>T: transfer(payer, 60.00)
    V-->>UI: HoldCaptured + HoldClosed

    Note over SDK,UI: on receipt timeout → "still confirming", never "failed"
```

## Agent capture under a scoped mandate

The refusal branch is the point: it's what makes the safety story verifiable
rather than asserted.

```mermaid
sequenceDiagram
    autonumber
    actor Merchant
    participant V as PreAuthVault
    participant A as Agent
    Note over A: deterministic worker, no model in the loop

    Merchant->>V: grantMandate(agent, perCaptureCap, totalCap, expiry)
    V-->>Merchant: MandateGranted
    loop every poll interval
        A->>V: read the merchant's open holds
        A->>V: capture(id, amount)
        alt inside both caps, before both expiries, not revoked
            V-->>A: HoldCaptured, and spent grows by amount
        else over the per-capture cap
            V-->>A: revert ExceedsPerCaptureCap(amount, cap)
        else over the lifetime cap
            V-->>A: revert ExceedsTotalCap(spent + amount, cap)
        else past the mandate expiry
            V-->>A: revert MandateHasExpired(expiry, now)
        end
        Note over A: a refusal moves no funds, and is logged with its name
    end
    Merchant->>V: revokeMandate(agent)
    V-->>Merchant: MandateRevoked
    A->>V: capture(id, amount)
    V-->>A: revert MandateIsRevoked(merchant, agent)
```

## State machine

See [`SPEC-PREAUTH.md`](./SPEC-PREAUTH.md) for storage layout and the full
revert matrix.

```mermaid
stateDiagram-v2
    [*] --> Active: authorize(merchant, amount, expiry)
    Active --> Active: capture(partial) ·· increaseAuthorization(extra)
    Active --> Captured: capture(remaining) / captureAndClose (merchant only)
    Active --> Voided: void — merchant releases
    Active --> Reclaimed: reclaim — at/after expiry, permissionless
    Captured --> [*]
    Voided --> [*]
    Reclaimed --> [*]
```

Capture is reachable only **strictly before** `expiry`. Once the deadline passes
the only transitions left are `Voided` and `Reclaimed`, both of which pay the
payer — which is what makes the payer's guarantee unconditional rather than a
race against the merchant.

Three transitions return money to the payer, and each emits its own event so an
indexer's log counts reconcile with `stats()`: `void` emits `HoldVoided`,
`reclaim` emits `HoldReclaimed`, and the remainder handed back by
`captureAndClose` emits `RemainderReleased` — not `HoldVoided`, because that hold
ends in `Captured` and `holdsVoided` is not incremented for it.

## Trust model

| Actor | Can do | Cannot do |
|---|---|---|
| **Payer** | Open a hold; add to it; get every un-captured cent back on void, close or expiry | Cancel a hold before expiry (that's the guarantee the merchant bought); claw back a legitimate capture |
| **Merchant** | Capture up to the authorized amount; void early (before **and** after expiry); grant and revoke agent mandates | Capture more than authorized; **capture at or after expiry**; capture after a hold closes; redirect funds to a third party; extend a hold's expiry |
| **Agent (mandated)** | Capture from its merchant's holds, to that merchant, within per-capture and cumulative caps, before mandate expiry | Choose a destination; open, void or **close** a hold; exceed either cap; act after revocation or expiry |
| **Anyone** | Trigger `reclaim` on an expired hold — funds go **only** to the recorded payer | Anything else |
| **Deployer / owner** | **Nothing.** There is no admin function over funds, state, or pausing. | Move, freeze, redirect, or inspect-and-seize any hold |

The last row is deliberate. Most submissions quietly retain an owner backdoor;
criterion 7 scores "user sovereignty" and we can claim it literally.

## Design decisions worth defending

1. **`evm_version = "paris"`** — the chain runs cdk-erigon validium; targeting
   Shanghai would emit `PUSH0`. Documented in `docs/AEVUM.md`.
2. **Polling, not subscriptions** — no public WebSocket exists on Aevum, so the
   SDK commits to HTTPS polling rather than silently failing on a dead
   `eth_subscribe`.
3. **Receipt timeout ≠ failure** — `waitForReceiptResilient` separates "unknown
   yet" from "reverted", so a laggy block never shows the user a false failure.
4. **SDK extracted from the app** — the Aevum-specific plumbing is a standalone
   MIT package so other builders can reuse it (criterion 8).
5. **Escrow, not allowance** — `authorize` actually moves tUSD8 into the vault.
   Tracking an `approve()` allowance is cheaper but isn't a hold: the payer can
   drain the balance and the reservation evaporates at capture time.
6. **Permissionless `reclaim` after expiry** — if only the payer could reclaim,
   a lost key would freeze funds until the merchant chose to void. Anyone may
   trigger the release, and it can only ever pay the recorded payer.
7. **No owner over funds** — there is no pause, no sweep, no admin capture. This
   costs us an emergency lever and buys a sovereignty claim we can prove by
   reading the ABI.

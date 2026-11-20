# Architecture

> Judging criterion 3 asks for "architectural flowcharts". These diagrams are
> Mermaid, so they render natively on GitHub — keep them in sync with the code.

## System overview

```mermaid
flowchart LR
    subgraph Client
        UI["app/ — Next.js UI<br/>status states, explorer links"]
        AGENT["agent / script<br/>(autonomous actions)"]
    end

    subgraph Shared
        SDK["packages/aevum-sdk<br/>chain · tUSD8 · receipts · errors"]
    end

    subgraph Chain["Aevum testnet · chain 44005"]
        CORE["Core contract(s)<br/>TBD"]
        TUSD8["tUSD8<br/>ERC-20 · 6 decimals"]
        EXP["explorer-test.qday.info"]
    end

    UI --> SDK
    AGENT --> SDK
    SDK -- "HTTPS JSON-RPC (no WS)" --> CORE
    CORE -- "transferFrom / transfer" --> TUSD8
    SDK -. "tx links" .-> EXP
```

## Core workflow

<!-- TODO: replace once the product scope is locked. Template below shows the
     level of detail judges are looking for: actors, the signature/approval
     step, the on-chain state transition, and the failure branch. -->

```mermaid
sequenceDiagram
    autonumber
    actor Payer
    participant UI as Next.js UI
    participant SDK as @aevum/sdk
    participant C as Core contract
    participant T as tUSD8

    Payer->>UI: initiate action
    UI->>SDK: build + simulate tx
    SDK-->>UI: gas estimate + decoded preview
    UI->>Payer: explicit approval screen (amounts, limits, expiry)
    Payer-->>UI: sign
    SDK->>T: approve(spender, cap)
    SDK->>C: action(...)
    C->>T: transferFrom(payer, ..., amount)
    C-->>SDK: event emitted
    SDK->>SDK: waitForReceiptResilient (polling, retries)
    SDK-->>UI: confirmed + explorer link
    UI-->>Payer: plain-language result

    Note over SDK,UI: on timeout → "still confirming", never "failed"
```

## State machine

<!-- TODO: the core contract's lifecycle. A clear state machine is the easiest
     way to show technical depth and to drive the test matrix. -->

```mermaid
stateDiagram-v2
    [*] --> Created
    Created --> Active: fund / authorize
    Active --> Settled: complete
    Active --> Cancelled: void / revoke
    Active --> Expired: deadline passes
    Settled --> [*]
    Cancelled --> [*]
    Expired --> [*]
```

## Trust model

| Actor | Can do | Cannot do |
|---|---|---|
| Payer | _TBD_ | _TBD_ |
| Merchant / payee | _TBD_ | _TBD_ |
| Agent (delegated key) | _TBD_ | _TBD_ |
| Contract owner | _TBD_ | _TBD_ |

Fill this in deliberately — it's how criterion 7 (least privilege, revocation,
user sovereignty) gets scored.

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

# Demo script (3–5 min)

Criterion 2: *"A well-paced, **reproducible** walkthrough showing the core flow,
agent actions, and **edge cases** working reliably on testnet"* plus
*"visible transaction hashes, explorer links, and verifiable state changes."*

Top 5 finalists present live on **15 Dec, 06:00 UTC**. Record the video anyway —
rehearsing it is what exposes the holes in the flow.

## Pre-flight (do this 30 min before, every time)

- [ ] `pnpm check:network <demo-address>` → green, and balances are non-zero
- [ ] Demo wallet has **tQDAY for gas** *and* **tUSD8** (two different balances)
- [ ] A second wallet funded, for the counterparty role
- [x] Contracts deployed and source-verified; addresses in `docs/DEPLOYMENTS.md`
- [ ] The UI is pointed at the deployed vault (`NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS`)
- [ ] Explorer tab already open on [the vault](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369), and a second on the permissionless reclaim in the log below
- [ ] Browser zoom ~125%, no other tabs, notifications off
- [ ] **Fallback:** a pre-recorded 60s screen capture of the happy path, in case
      the testnet stalls mid-demo. Say so openly if you use it.

## Beat sheet

| Time | Beat | On screen |
|---|---|---|
| 0:00–0:30 | **The problem**, in one concrete sentence about one real person. No "web3 is broken". | Title slide |
| 0:30–1:00 | **What we built**, one sentence, then straight into the product. | App, empty state |
| 1:00–2:15 | **Happy path, end to end.** Narrate the approval screen: amount, cap, expiry. Click through. Show the explorer link as it appears. | App → explorer tab |
| 2:15–2:45 | **Verifiable state change.** Read the value off the explorer / `cast call`, not off our own UI. | Explorer |
| 2:45–3:30 | **The agent acts autonomously** inside its mandate — and then **hits the cap and is refused**. The refusal is the money shot. | App / terminal |
| 3:30–4:00 | **Instant revocation.** Kill the mandate in one click; show the agent's next attempt failing. | App |
| 4:00–4:30 | **One edge case**: expiry auto-release, or partial settlement, or a double-submit being rejected. | App |
| 4:30–5:00 | **Why it matters + roadmap to the February mainnet.** | Slide |

## Rules of thumb

- **Never show raw hex to the audience.** Every error in the demo must be a
  plain sentence (that's what `humanizeTxError` is for).
- **Show one failure on purpose.** A demo where nothing can go wrong reads as a
  demo where nothing was tested. A refused over-cap payment is the single most
  persuasive moment available to us.
- **Read state from the explorer, not from our UI.** Our UI could be lying; the
  explorer can't.
- Keep every transaction hash visible long enough to be copied.
- If the chain is slow, keep talking — the SDK's "still confirming" state is
  designed exactly for this moment. Point that out; it's a feature.

## Transaction log for the submission

Every transaction below is real, on Aevum testnet (chain 44005), and succeeded.
Together they put the contract on chain and walk it through **every state the
hold lifecycle has**, which means a judge can replay the whole state machine
without running anything or holding any funds.

Vault: [`0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369`](https://explorer-test.qday.info/address/0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369)
· payer `0xE7b7…7842` · merchant `0xd1E3…8893` · agent `0x8FE3…e67A`

### Deployment

| Step | Tx | Block |
|---|---|---|
| Deploy `PreAuthVault`, bound to tUSD8 | [`0xe841a8dc…282f1738`](https://explorer-test.qday.info/tx/0xe841a8dcfc542713afa6a8df3d0cd23940366ea4ba0a64a5adc70a15282f1738) | 4253874 |

### Seeding the seven holds

| # | Step | Tx | Block |
|---|---|---|---|
| 1 | Payer approves the vault for tUSD8 | [`0x74bbdee9…b83a68e7`](https://explorer-test.qday.info/tx/0x74bbdee9e412c83e4c4c86586c957399f2e73f30a9cde4380832c4a2b83a68e7) | 4254010 |
| 2 | `authorize` → hold #1 | [`0xff033ca1…ca4cdbbf`](https://explorer-test.qday.info/tx/0xff033ca1675b57daac066a075ed23a3842e37ec4a65ab51c7fd52681ca4cdbbf) | 4254013 |
| 3 | `authorize` → hold #2 | [`0x44987b57…0975adfe`](https://explorer-test.qday.info/tx/0x44987b57dfe12b4342bfa3f734d27f810b539fb5dc52819e5a0159b60975adfe) | 4254015 |
| 4 | `authorize` → hold #3 | [`0x2d74314b…b76b2982`](https://explorer-test.qday.info/tx/0x2d74314b211d67ed04c060fc7df56206ec5f4b5a38c8c7d3e56ca5c1b76b2982) | 4254017 |
| 5 | `authorize` → hold #4 | [`0xf62141d0…d1e6b4e4`](https://explorer-test.qday.info/tx/0xf62141d0d8725c0fbc6dc70c589655ecc2c9df59e042eb34f96bfae1d1e6b4e4) | 4254019 |
| 6 | `authorize` → hold #5, short expiry | [`0x8e14e4aa…e945a361`](https://explorer-test.qday.info/tx/0x8e14e4aadb977ce61766e5bd6fc6debe836d15f1122450bb575d2f50e945a361) | 4254021 |
| 7 | `authorize` → hold #6 | [`0xeb4df882…ade80b1c`](https://explorer-test.qday.info/tx/0xeb4df882d8f0aebad5418d0d4979a20121cd22215a85a2f78a13c164ade80b1c) | 4254023 |
| 8 | `authorize` → hold #7 | [`0x55026d03…cc03b0a1`](https://explorer-test.qday.info/tx/0x55026d0316d4a391e23ea4aa9103f93cbbc1e513921db17b401d8f68cc03b0a1) | 4254026 |
| 9 | **Partial capture** on #2 — 0.40 of 0.95, hold stays `Active` | [`0xb9e4463c…386d37e7`](https://explorer-test.qday.info/tx/0xb9e4463ce832aaa579ed3e8b01ea79523ade5742d91db2647ce4f3ff386d37e7) | 4254028 |
| 10 | **`captureAndClose`** on #3 — the checkout path, remainder returned in the same tx | [`0xf74f830b…bce575ab4`](https://explorer-test.qday.info/tx/0xf74f830bb108b45bfe6e7c94cbbb04c430fe06b49f615b093cea192bce575ab4) | 4254031 |
| 11 | **`void`** on #4 — merchant releases, payer whole | [`0x5a6b6da7…74aa5b4f`](https://explorer-test.qday.info/tx/0x5a6b6da7e5daab1b05b4d5bcfe54e3210229274627ef37beb8f0b67074aa5b4f) | 4254033 |
| 12 | `grantMandate` to the agent | [`0x0b24c9b1…906e8def`](https://explorer-test.qday.info/tx/0x0b24c9b19f265ed20ef59a959f7f477b9d7bec6f76324d458f45f826906e8def) | 4254035 |
| 13 | **Agent captures** 0.25 on #6, inside its caps | [`0xd4ddb0dd…8363fcf2`](https://explorer-test.qday.info/tx/0xd4ddb0dd6cd5df0f3e9948aaf49a2c50a7ce8ad89baf91bb06c4b4718363fcf2) | 4254038 |
| 14 | `grantMandate` to a second agent on #7 | [`0x39036f55…ed268f54`](https://explorer-test.qday.info/tx/0x39036f55ae0093efb84f45e60da336baf2c74b2875eac7c3165a2613ed268f54) | 4254040 |
| 15 | **`revokeMandate`** — the kill switch, same block, no agent cooperation | [`0xdc626c8a…77d6e1a8`](https://explorer-test.qday.info/tx/0xdc626c8a0be5377c1b738b4a31fa533d95cc3769e07524b87a27776677d6e1a8) | 4254042 |

### The edge case, and the one worth opening

| Step | Tx | Block |
|---|---|---|
| **`reclaim` on expired hold #5, sent by `0x3b8EFe3c…77B86`** — an address with no relationship to any hold. It received **nothing** and paid the gas. | [`0x13d2bc66…541f4a05e`](https://explorer-test.qday.info/tx/0x13d2bc66c52c12293f9ba7f1c96f1d2293ffd6669893f06a546179c541f4a05e) | 4254341 |

That last one is the transaction to open during the demo. "`reclaim` is
permissionless and pays only the payer" is a sentence; a stranger's transaction
that moved someone else's money back to them and earned the sender nothing is
the proof.

### Verify the end state yourself, no key required

```bash
cast call 0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369 \
  'stats()((uint64,uint64,uint64,uint64,uint128,uint128,uint128,uint128))' \
  --rpc-url https://rpc-test.qday.info
#  ^opened          ^reclaimed  ^authorized      ^returned
#     ^captured  ^voided            ^captured       ^by an agent

cast call 0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369 \
  'solvency()(uint256,uint256,bool)' --rpc-url https://rpc-test.qday.info
```

Amounts are 6-decimal, so `1820000` is `1.82 tUSD8`.

**Do not rehearse against a memorised figure.** The vault is live and shared,
and the counters only go up — an earlier draft of this file quoted a `stats()`
tuple and it was stale within hours of its own `pnpm e2e:lifecycle` runs. What
is stable is the arithmetic:

```
totalAuthorized  ==  totalCaptured + totalReturned + totalHeld
solvency()       ->  balance == owed, healthy
```

Do that subtraction live, on camera, against whatever the chain returns. It is a
better moment than reading a number off a slide, because the audience watches
you check rather than watching you assert — and read it off the chain rather
than off our UI, because our UI could be lying and the chain cannot.

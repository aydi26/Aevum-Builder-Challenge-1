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
- [ ] Contracts deployed, addresses in `docs/DEPLOYMENTS.md` and in the UI
- [ ] Explorer tab already open on the contract address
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

Paste the demo's real hashes here so judges can replay the whole flow.

| Step | Tx hash | Explorer |
|---|---|---|
| _TBD_ | `0x…` | [view](https://explorer-test.qday.info) |

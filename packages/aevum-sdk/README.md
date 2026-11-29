# `@aevum/sdk`

A small, MIT-licensed TypeScript toolkit for building on the **Aevum testnet** —
the official testnet of [QDay.io](https://qday.io). Extracted from our Aevum
Builder Challenge #1 submission so any other builder can reuse it.

Depends on `viem` only. No React, no wallet-connector lock-in. ESM.

```bash
pnpm add @aevum/sdk viem
```

## What it gives you

### Chain, token and plumbing

| Export | Why you want it |
|---|---|
| `aevumTestnet` | viem chain definition for chain `44005`, with **no WebSocket entry** (QDay publishes none, and a dead WS transport fails silently). |
| `aevumAddChainParams` | Ready-made EIP-3085 payload for `wallet_addEthereumChain`. |
| `TUSD8`, `tusd8()`, `formatTusd8()`, `labelTusd8()` | tUSD8 is **6 decimals, not 18**. These helpers are the fix for the 10^12 bug everyone hits once. |
| `erc20Abi` | The ERC-20 surface we use, plus tUSD8's live `permit` (EIP-2612) and `transferWithAuthorization` / `receiveWithAuthorization` / `cancelAuthorization` (EIP-3009) entries. |
| `createAevumPublicClient/WalletClient` | Clients pre-configured with RPC retries, a 2s polling interval and JSON-RPC batching. |
| `waitForReceiptResilient()` | Keeps polling across receipt timeouts, and distinguishes "still pending" from "reverted" — so your UI never reports a successful payment as failed. |
| `explorer.tx/address/block/token` | Explorer links, which the challenge judges on directly. |
| `humanizeTxError()` | Turns any viem/RPC error — including every `PreAuthVault` custom error, with its arguments — into one plain sentence a first-time user can act on. |

### Fiducia — authorize / capture / void for tUSD8

`Fiducia` is the card-rail primitive stablecoins lack: a payer escrows a hold with
a mandatory expiry, the merchant captures part or all of it, and everything
un-captured returns to the payer on void, close or expiry. On top sits a scoped
agent mandate (per-capture cap, cumulative cap, hard expiry, instant
revocation).

| Export | Why you want it |
|---|---|
| `fiduciaAbi` | The full `PreAuthVault` ABI as typed TypeScript — **including every custom error**, which is what lets `humanizeTxError` name a revert instead of showing hex. Not a JSON import, so you need no `resolveJsonModule` and no bundler that handles JSON. |
| `HoldState`, `holdStateLabel()` | The lifecycle enum, in the contract's numeric order, with a human label. |
| `Hold`, `Mandate`, `Stats`, `Solvency` | Decoded structs. Every amount and timestamp is a `bigint`. |
| `readHold`, `readHolds`, `readMandate`, `readRemaining`, `readMandateHeadroom`, `readStats`, `readSolvency`, `readNextHoldId`, `readVaultToken` | Typed reads that return decoded structs, not raw tuples. |
| `canCapture`, `canCaptureAndClose`, `canClose`, `canVoid`, `canReclaim`, `canIncreaseAuthorization` | The state machine, client-side, so a disabled button can always explain itself. |
| `isActive`, `isTerminal`, `isExpired`, `capturableAmount` | The cheap derived facts. |
| `encodeAuthorize` … `encodeRevokeMandate` | `{to, data}` for every mutation, so you can sign with any wallet, batch in a Safe, or send from a keeper. |
| `MAX_HOLD_DURATION`, `expiryFromNow()`, `assertValidExpiry()`, `formatExpiry()` | Expiry arithmetic with the vault's bounds checked **before** you spend gas. |
| `fetchFiduciaLogs`, `watchFiduciaEvents`, `fiduciaEventsFromReceipt` | Event reading that respects the RPC's 1000-block range cap. See [Events](#events-there-is-no-websocket). |

## Read-only: no wallet, no private key

Everything below runs against the public RPC with nothing signed and nothing
installed. It is the fastest way to check the SDK works for you.

```ts
import {
  createAevumPublicClient,
  explorer,
  formatExpiry,
  holdStateLabel,
  labelTusd8,
  readHold,
  readSolvency,
  readStats,
  capturableAmount,
} from "@aevum/sdk";

const pub = createAevumPublicClient();
const vault = "0xYourDeployedPreAuthVault";

// Is the vault solvent? `healthy` must be true in every block.
const {balance, owed, healthy} = await readSolvency(pub, vault);
console.log(`holds ${labelTusd8(balance)}, owes ${labelTusd8(owed)} — healthy: ${healthy}`);

// Activity counters, without indexing a single log.
const stats = await readStats(pub, vault);
console.log(`${stats.holdsOpened} opened, ${stats.holdsCaptured} captured`);

// One hold, fully decoded.
const hold = await readHold(pub, vault, 1n);
console.log(holdStateLabel(hold.state));                 // "Active"
console.log(labelTusd8(capturableAmount(hold)));         // "60.00 tUSD8"
console.log(`expires ${formatExpiry(hold.expiry)}`);     // "expires 3 December 2025 at 14:02 UTC"
console.log(explorer.address(vault));
```

## Worked flow: authorize → capture → void

Amounts are in tUSD8 base units throughout — 6 decimals, so `tusd8("200")` is
`200_000_000n`. **Never `parseEther` a tUSD8 amount.**

```ts
import {encodeFunctionData} from "viem";
import {
  TUSD8,
  createAevumPublicClient,
  createAevumWalletClient,
  encodeAuthorize,
  encodeCaptureAndClose,
  encodeVoid,
  erc20Abi,
  expiryFromNow,
  fiduciaEventsFromReceipt,
  humanizeTxError,
  labelTusd8,
  explorer,
  tusd8,
  waitForReceiptResilient,
} from "@aevum/sdk";

const pub = createAevumPublicClient();
const vault = "0xYourDeployedPreAuthVault";

const payer = createAevumWalletClient(process.env.PAYER_KEY as `0x${string}`);
const merchant = createAevumWalletClient(process.env.MERCHANT_KEY as `0x${string}`);

async function send(wallet: typeof payer, call: {to: `0x${string}`; data: `0x${string}`}) {
  // No gas fields: Aevum runs EIP-1559 and the wallet prices it.
  const hash = await wallet.sendTransaction({...call, account: wallet.account});
  console.log("submitted:", explorer.tx(hash));          // criterion 2: visible on-chain proof
  return waitForReceiptResilient(pub, hash);
}

try {
  // ── 1. Approve, then authorize a 200.00 tUSD8 hold for 24 hours ──────────
  // `authorize` escrows the funds, so the vault needs an allowance first.
  await send(payer, {
    to: TUSD8.address,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [vault, tusd8("200")],
    }),
  });

  // expiryFromNow validates the vault's bounds here, not on-chain: an
  // off-by-one expiry is miserable to debug from a revert.
  const expiry = expiryFromNow(24 * 60 * 60);

  const opened = await send(
    payer,
    encodeAuthorize(vault, {merchant: merchant.account.address, amount: tusd8("200"), expiry}),
  );

  // Read the new id out of the receipt rather than guessing from nextHoldId(),
  // which another payer may have moved in the meantime.
  const authorized = fiduciaEventsFromReceipt(opened).find((e) => e.name === "HoldAuthorized");
  if (!authorized) throw new Error("no HoldAuthorized in the receipt");
  const id = authorized.id;
  console.log(`hold #${id} for ${labelTusd8(authorized.amount)}`);

  // ── 2. Capture 140.00 and hand the remaining 60.00 back, in one tx ───────
  // Merchant only: a mandated agent calling this reverts AgentMayNotClose.
  const captured = await send(merchant, encodeCaptureAndClose(vault, {id, amount: tusd8("140")}));
  for (const event of fiduciaEventsFromReceipt(captured)) {
    // HoldCaptured(140.00) then RemainderReleased(60.00) — the payer is whole
    // again immediately, with no second transaction and no waiting for expiry.
    console.log(event.name, "amount" in event ? labelTusd8(event.amount) : "");
  }

  // ── 3. Or, for a hold you want to release untouched ──────────────────────
  // await send(merchant, encodeVoid(vault, {id: otherId}));
} catch (err) {
  const friendly = humanizeTxError(err);
  console.error(friendly.title, friendly.hint ?? "");
  // e.g. "Hold #3 has only 60.00 tUSD8 left, but the capture asked for 61.00 tUSD8."
  //      "Capture 60.00 tUSD8 or less. To take the rest and release the remainder
  //       in one go, use captureAndClose."
}
```

## Disabled buttons that explain themselves

Every `can*` helper returns `{ok: true} | {ok: false, reason: string}`, where
`reason` is a finished sentence. The check order mirrors the contract's revert
order exactly, so the first thing it rejects is the first thing the contract
would have.

```ts
import {canCapture, canReclaim, nowSeconds, readHold, readMandate} from "@aevum/sdk";

const hold = await readHold(pub, vault, 1n);
const mandate = await readMandate(pub, vault, hold.merchant, agentAddress);

const check = canCapture(hold, agentAddress, mandate, nowSeconds(), tusd8("75"));
// {ok: false, reason: "That capture of 75.00 tUSD8 is over the agent's 60.00 tUSD8 per-capture limit."}
```

```tsx
<button disabled={!check.ok} title={check.ok ? undefined : check.reason}>
  Capture
</button>
```

`canReclaim` takes no caller, because `reclaim` is permissionless by design: the
funds can only go to the recorded payer, so a keeper that sweeps expired holds
gains nothing but the gas bill.

`canClose` and `canCaptureAndClose` exist because `captureAndClose` is
**merchant only** — a mandated agent calling it reverts `AgentMayNotClose`.
Closing returns the whole un-captured remainder to the payer, so an agent
allowed to do it could destroy a 500 tUSD8 authorization with a one-unit
capture: no money would reach the agent, but the merchant would lose the hold,
and the damage would scale with the merchant's open holds rather than with the
mandate's `totalCap`. An agent that should settle a hold in full captures the
exact remainder with `capture`, which closes it without discarding anything.

Check order matters, and these helpers follow the contract's: `_capture` now
validates **authority before the amount**, so a stranger asking for more than
the remainder is told they are not authorized, not handed an amount error. And
`increaseAuthorization` checks the payer before the expiry, so someone who is
not the payer is told that rather than told about a deadline that was never
their business.

**The contract is always the authority.** These helpers read a snapshot that can
be a block stale, and they cannot see your token balance or allowance. Treat
`{ok: true}` as "worth trying", never as a guarantee.

## Events: there is no WebSocket

Aevum publishes no WebSocket endpoint and `eth_subscribe` is unsupported
(`notifications not supported`; the WS upgrade returns HTTP 200 instead of 101).
Everything here is HTTPS polling. Two facts shape the design, both verified
against the node:

1. **The block range cap is hard.** `toBlock - fromBlock <= 1000` is accepted;
   1001 fails with exactly `block range too large, max range: 1000`. There is no
   full-history scan — `fromBlock: "0x0", toBlock: "latest"` fails the same way.
   So `DEFAULT_LOG_CHUNK_SPAN` is **1000**: the node's own limit, not a guess.
   At Aevum's ~1.0s block time that is only about 18 minutes of history per
   request, so a backfill from a deployment block is a loop. The knob is exposed
   (`chunkSpan`) and the scanner halves its window automatically if a provider
   turns out to be stricter.
2. **An unbounded query lies.** `eth_getLogs` with no `fromBlock`/`toBlock`
   returns `{"result":[]}` with *no error* — it silently means `latest..latest`.
   An empty array that actually means "you asked wrong" is the worst possible
   failure mode for an indexer, so `fetchFiduciaLogs` throws
   `FiduciaBlockRangeError` rather than pass such a call through.

Server-side **filters do work**, though: `eth_newFilter` and
`eth_getFilterChanges` are both functional. So `watchFiduciaEvents` uses a filter
for the live tail and chunked `eth_getLogs` for backfill and recovery. Erigon
filters are per-node and expire when idle, so a filter id *will* eventually be
dropped; when that happens the watcher catches up with `eth_getLogs` from its
cursor and reinstalls the filter. A node with no filter support at all falls back
to polling permanently.

```ts
import {fetchFiduciaLogs, watchFiduciaEvents} from "@aevum/sdk";

// Bounded backfill. Both bounds are mandatory; persist `nextFromBlock`.
const {events, nextFromBlock, requests} = await fetchFiduciaLogs(pub, {
  address: vault,
  fromBlock: deploymentBlock,
  toBlock: await pub.getBlockNumber(),
  // chunkSpan: 1000n,                    // the default, and the node's maximum
  eventNames: ["HoldAuthorized", "HoldCaptured"],
  onProgress: (p) => console.log(`scanned ${p.fromBlock}–${p.toBlock}`),
});
console.log(`${events.length} events in ${requests} requests`);

// Live tail with a stop handle.
const sub = watchFiduciaEvents(pub, {
  address: vault,
  fromBlock: nextFromBlock,               // omit to start at the head
  onEvents: (batch) => {
    for (const event of batch) {
      switch (event.name) {               // discriminated on `name`
        case "HoldAuthorized":
          console.log(`#${event.id} ${labelTusd8(event.amount)} from ${event.payer}`);
          break;
        case "HoldCaptured":
          console.log(`#${event.id} captured ${labelTusd8(event.amount)}`, event.isAgent ? "(agent)" : "");
          break;
        default:
          console.log(event.name, explorer.tx(event.transactionHash));
      }
    }
  },
  onCursor: (block) => saveCursor(block),  // resume here after a restart
  onTransport: (t, why) => console.log(`[${t}] ${why}`),
  onError: (err) => console.warn(humanizeTxError(err).title),
});

// later
sub.stop();
```

There are **three release paths and one event each**, which `FIDUCIA_RELEASE_EVENT_NAMES`
spells out: `void` emits `HoldVoided`, `reclaim` emits `HoldReclaimed`, and
`captureAndClose`'s refund emits `RemainderReleased` — deliberately not
`HoldVoided`, because that hold ends in `Captured` and reusing the event would
make a log count of voids disagree with `stats().holdsVoided`. Decode all three
or your "returned to payer" total will come out short.

`fetchFiduciaLogsInBlock(pub, {address, blockHash})` queries by block hash, which
bypasses the range cap entirely — handy when you already hold a receipt's
`blockHash`. `fiduciaEventsFromReceipt(receipt)` decodes your own transaction's
logs with no RPC call at all.

## Plain-language errors

Judging criterion 1 asks for plain-language error handling, and the default
failure mode of an EVM dapp is a 400-character hex blob in a red toast.
`humanizeTxError` maps **every** `PreAuthVault` custom error — all 24, including
the two inherited from OpenZeppelin — to one sentence, using the error's
arguments where they help:

| Revert | What the user reads |
|---|---|
| `HoldExpired(3, 1764770520)` | "Hold #3 expired on 3 December 2025 at 14:02 UTC, so it can only be returned to the payer now." |
| `CaptureExceedsRemaining(2, 61e6, 60e6)` | "Hold #2 has only 60.00 tUSD8 left, but the capture asked for 61.00 tUSD8." |
| `ExceedsTotalCap(160e6, 150e6)` | "That capture would take the agent to 160.00 tUSD8, past its 150.00 tUSD8 lifetime cap." |
| `MandateIsRevoked(m, a)` | "The mandate for 0x3333…3333 was revoked." |
| `AgentMayNotClose(5, a)` | "0x3333…3333 may capture hold #5, but only the merchant can close it and release the remainder." |
| `SafeERC20FailedOperation(token)` | "The tUSD8 transfer was rejected." + the missing-approval hint |
| `AmountTooLarge(1e30)` | "That amount is too large for the vault to record." + "tUSD8 has 6 decimals, not 18 — this is almost always a parseEther mistake." |

This only works because `fiduciaAbi` carries the `error` entries: viem resolves a
custom error's *name* from the ABI, so an ABI without them degrades every revert
into hex. If you trim the ABI, keep the errors.

Each result carries a `code` for analytics (`capture_exceeds_remaining`,
`mandate_cap_exceeded`, `hold_expired`, …) and the untouched `raw` string for a
"details" disclosure. `describeFiduciaRevert(name, args)` exposes the same wording
if you already hold a decoded revert, and `extractRevertDetail(err)` pulls a
name and its arguments back out of a nested viem error.

## Known constraints on Aevum testnet

- **No public WebSocket** → no `eth_subscribe`. Poll `eth_getLogs`, or use
  `eth_newFilter` for a live tail. See [Events](#events-there-is-no-websocket).
- **`eth_getLogs` caps the range at 1000 blocks**, and an unbounded query
  returns `[]` instead of erroring.
- **Blocks are ~1.0s**, so 1000 blocks is roughly 18 minutes of history.
- The node is `cdk-erigon ... validium` (Polygon CDK family): compile Solidity
  for `evm_version = "paris"` and avoid Cancun-only opcodes
  (`TSTORE`/`TLOAD`, `MCOPY`, `BLOBBASEFEE`).
- **EIP-1559 is active** (`baseFeePerGas` present, `eth_feeHistory` works,
  `eth_maxPriorityFeePerGas` answers). Do not pin legacy gas; let the wallet
  price the transaction. Nothing in this SDK sets gas fields.
- **JSON-RPC batching works** and no rate limiting was observed even at 60
  concurrent requests, so `createAevumPublicClient` batches by default. Pass
  `{batch: false}` to turn it off.
- Gas is paid in **tQDAY**, which is a different balance from tUSD8. Users will
  hit this; `humanizeTxError` has a dedicated message for it.
- tUSD8 is a Circle FiatTokenV2 fork behind Circle's `FiatTokenProxy`, which
  uses the **unstructured-storage** pattern rather than EIP-1967 — the EIP-1967
  implementation slot reads zero, and the address lives at slot
  `0x7050c9e0...`. It has live `permit` (EIP-2612) and EIP-3009 authorization
  transfers; `erc20Abi` declares them so a gasless flow needs no SDK release,
  but nothing in Fiducia uses them yet — `authorize` takes the ordinary
  approve + `transferFrom` path.
- Faucet: 5 tQDAY / 24h at https://faucet.qday.info/en, plus `/faucet <address>`
  in the QDay Discord for 1 tQDAY + 5 tUSD8.

## Development

```bash
pnpm install
pnpm --filter @aevum/sdk build        # tsc, emits dist + declarations
pnpm --filter @aevum/sdk typecheck    # src and tests
pnpm --filter @aevum/sdk test         # vitest
```

`fiduciaAbi` is generated from `contracts/out/PreAuthVault.sol/PreAuthVault.json`
and committed as formatted TypeScript. `test/abi-drift.test.ts` diffs the two by
canonical signature, so run `forge build` before `pnpm test` if you have touched
the contract — the drift test skips when the artifact is missing, so a fresh
clone still passes.

## License

MIT.

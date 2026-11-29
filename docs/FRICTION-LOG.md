# Friction log — building on Aevum / QDay

Developer feedback for the QDay team, written while building **Fiducia** (an escrowed
authorize / capture / void vault for tUSD8) during Aevum Builder Challenge #1. Every entry
below is something that actually cost time in this repository, with the artifact that still
documents it — a comment in `foundry.toml`, a type annotation in the SDK, a webpack alias
list — so none of it is retrospective storytelling. **No entry carries a time cost**: none
was recorded while the work happened, and inventing one would be the only invented number
in this repository. The entries are ordered by how much they would have cost a newcomer, not
by clock time. All RPC outputs quoted here were produced against
`https://rpc-test.qday.info` on 27 Nov 2026 and are reproducible with the `curl` commands
shown.

## What I built, and with which Aevum tools

| Tool | How I used it |
|---|---|
| **tUSD8** (`0x456569838f1d43009A91ebA4263147Afd7233483`) | The escrowed asset. Its `decimals() == 6` is pinned in three places — `contracts/src/AevumConstants.sol`, `packages/aevum-sdk/src/tokens.ts`, and the `MockTUSD8` test token — and re-read from the chain by `pnpm check:network`, which exits non-zero if it ever changes. |
| **tQDAY** (native gas) | Treated as a balance distinct from the money everywhere. `humanizeTxError` has a dedicated branch so "insufficient funds for gas" renders as "Not enough tQDAY to cover network fees" with a faucet link, instead of a user concluding their tUSD8 vanished. |
| **JSON-RPC over HTTPS** | Every read and write. `createAevumPublicClient` sets `retryCount: 3`, `retryDelay: 500`, `timeout: 20_000`, because an unretried read on a public testnet renders in the UI as a blank number rather than an error. |
| **`eth_getLogs`** | The only event path, since there is no WebSocket. Range-limited to 1000 blocks (see entry 3), so reads are chunked and the block bounds are always explicit. |
| **`eth_call`** | Used as a probe as well as a read: the EVM-version questions in entry 2 were settled by `eth_call`-ing raw bytecode rather than by reading documentation. |
| **cdk-erigon validium** | `evm_version = "paris"`, classic `ReentrancyGuard` rather than `ReentrancyGuardTransient`, and no `MCOPY`/`TSTORE`/`TLOAD` anywhere in `contracts/`. |
| **Blockscout explorer** (`explorer-test.qday.info`) | Every mutating action renders an `explorer.tx(hash)` link, built in one place (`packages/aevum-sdk/src/explorer.ts`) so the base URL stays configurable. Also the verification target — see entry 7. |
| **Faucets** (web + Discord) | The only source of test funds, and the step most likely to stop a new contributor dead. See entry 6. |

## Where it got hard, and how I got through it

### 1. The Foundry root has to be the repository root (time cost: not measured)

**What broke.** `forge build` from `contracts/` could not resolve
`@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol`. Moving the remapping around
produced a second failure instead: `forge install` wrote its submodule into a `lib/` that
the build was no longer looking at.

**Root cause.** Two tools disagree about where the project root is. `forge install` writes
to `./lib` relative to the Foundry root, and the OpenZeppelin dependency comes from npm, so
it lives in `./node_modules` relative to the *repository* root. If the Foundry root is
`contracts/`, those two directories are on opposite sides of the boundary and no single set
of `libs`/`remappings` can see both. Found by running `forge config` and comparing the
resolved `libs` paths against where each dependency had actually been written.

**What I did.** Put `foundry.toml` at the repository root and point `src`, `test`, `script`,
`out`, `cache_path` and `broadcast` down into `contracts/`, with
`libs = ["lib", "node_modules"]`. The reasoning is a comment at the top of `foundry.toml`
so nobody "tidies" it back. The consequence is an ordering constraint: **`pnpm install`
must run before `forge build`**, which is now stated in `README.md`, `AGENTS.md` and CI.

**Result:** `forge build` succeeds from the repository root with no `--root` flag, and
`forge test -vv` runs clean — 15 tests when this was written, 240 now.

### 2. Which EVM version does the validium actually accept? (time cost: not measured)

**What broke.** Nothing yet — which was the problem. The folklore is that zkEVM-family
chains reject `PUSH0`, solc ≥ 0.8.20 emits `PUSH0` by default, and a deploy that fails for
that reason fails *after* you have spent faucet gas. There was no published statement of
the supported EVM version to check against.

**Root cause.** Absence of documentation. Resolved by probing the node directly rather than
reasoning about the client's lineage: `eth_call` against raw bytecode, with no deployment
and no gas.

```bash
# PUSH1 0x42; PUSH0; MSTORE; PUSH1 0x20; PUSH0; RETURN
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":null,"data":"0x60425f5260205ff3"},"latest"]}'
# -> {"result":"0x00...42"}   PUSH0 executed; both offsets came from it

curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":2,"method":"eth_call","params":[{"to":null,"data":"0x60425c00"},"latest"]}'
# -> {"error":{"code":-32000,"message":"invalid opcode: TLOAD"}}
```

So **Shanghai is live** (block headers also carry `withdrawalsRoot`) and **Cancun is not**.
The node names unknown opcodes in the error, which makes this probe trustworthy in both
directions.

**What I did.** Kept `evm_version = "paris"` but changed *why*: it is belt-and-braces for
the prover path, which `eth_call` cannot reach, not a workaround for a PUSH0 rejection that
does not exist on this node. The ban on `TSTORE`/`TLOAD`/`MCOPY`/`BLOBBASEFEE` and on
`ReentrancyGuardTransient` is confirmed necessary, so `PreAuthVault` uses the classic
`ReentrancyGuard`. `docs/AEVUM.md` now states the measurement instead of the folklore.

**Result:** the EVM-target decision rests on two reproducible `eth_call` probes rather than
on a blog post, and the contract compiles and tests clean at `paris` — and has since
deployed and verified at `paris` on the live chain, which is the part `eth_call` could not
prove. 8,974 bytes of runtime code.

### 3. No WebSocket, and `eth_getLogs` reaches back 18 minutes (time cost: not measured)

**What broke.** viem's and wagmi's watchers default to `eth_subscribe` where a transport
supports it, and the first instinct was to add a `ws://` URL to the chain definition and
move on. There is no public WebSocket to add. A WebSocket upgrade request returns HTTP 200
rather than 101, and over HTTP the method is refused outright:

```bash
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_subscribe","params":["newHeads"]}'
# -> {"error":{"code":-32000,"message":"notifications not supported"}}
```

Then the backfill broke for a different reason:

```bash
# 1001 blocks
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getLogs","params":[{"fromBlock":"0x40DB00","toBlock":"0x40DEE9"}]}'
# -> {"error":{"code":-32000,"message":"block range too large, max range: 1000"}}

# no bounds at all — note there is no error
curl -s -X POST -H 'Content-Type: application/json' https://rpc-test.qday.info \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getLogs","params":[{"address":"0x456569838f1d43009A91ebA4263147Afd7233483"}]}'
# -> {"result":[]}
```

**Root cause.** Two distinct limits with one shared symptom ("no events arrive"). The first
is the missing subscription transport. The second is a 1000-block ceiling on `eth_getLogs`
— and, far worse, **a request with the block bounds omitted returns an empty array with no
error at all.** That is silent data loss: the call looks successful, the UI shows "no
activity", and nothing anywhere says the query was never run over any range. At roughly
one-second blocks, 1000 blocks is about **18 minutes** of history per request.

**What I did.** The chain definition in `packages/aevum-sdk/src/chain.ts` carries **no
`webSocket` entry at all**, with a comment explaining that a guessed `ws://` would make
viem silently prefer a dead transport. Polling is explicit and centralised
(`DEFAULT_POLLING_INTERVAL = 2_000`), block bounds are always set, and log reads are
chunked to 1000. Worth recording for the next person: `eth_newFilter`,
`eth_newBlockFilter` and `eth_getFilterChanges` *do* work on this node, so the live tail can
use a server-side filter and only backfill needs chunked `getLogs` — Erigon filters are
per-node and expire on idle, so they supplement chunking rather than replace it.

**Result:** no code path in this repository depends on `eth_subscribe`, and none issues an
unbounded `eth_getLogs`.

### 4. tUSD8 has 6 decimals, and `parseEther` is wrong by 10^12 (time cost: not measured)

**What broke.** The classic. `parseEther("1")` for a tUSD8 amount is one *million* tUSD8.
On a testnet with a 3,227,400.00 supply, a single mistaken `parseEther` is most of the
float.

**Root cause.** tUSD8 reports `decimals() == 6`, confirmed live:

```bash
cast call 0x456569838f1d43009A91ebA4263147Afd7233483 'decimals()(uint8)' \
  --rpc-url https://rpc-test.qday.info   # -> 6
```

The muscle memory of every EVM developer says 18, and nothing fails loudly when you get it
wrong — the transaction either reverts for insufficient balance (confusing) or succeeds and
moves a fortune (worse).

**What I did.** Removed the opportunity to type the wrong thing. `tusd8()` /
`formatTusd8()` in the SDK, `AevumConstants.toUnits(whole, cents)` in Solidity, the decimal
count asserted by `pnpm check:network` on every run, and a test named
`test_oneTusd8IsNotOneEther` that fails if anyone ever conflates them. The scenario tests
print money as money (`200.00`, not `200000000`) precisely so a reviewer can see a wrong
magnitude at a glance.

**Result:** zero decimal bugs reached a commit, and the amount convention is now stated in
one line of `llms.txt` that an agent can read before calling anything:
`1 tUSD8 == "1000000"`.

### 5. A receipt timeout is not a failure (time cost: not measured)

**What broke.** `waitForTransactionReceipt` throwing after its default window, on a chain
where a receipt can lag. The naive handling turns that exception into a red "payment
failed" toast — for a transaction that then confirms. During a live demo that is the worst
possible wrong answer, because the user's next move is to pay twice.

**Root cause.** Conflating three different outcomes — mined-and-reverted, mined-and-
succeeded, and not-yet-known — into one `catch` block.

**What I did.** `waitForReceiptResilient` in `packages/aevum-sdk/src/client.ts` retries only
on `WaitForTransactionReceiptTimeout` and rethrows everything else immediately, because a
replaced or reverted transaction is a real answer that must propagate. On exhausting a real
deadline it throws a distinct `ReceiptTimeoutError`, which `humanizeTxError` maps to the
`pending_unknown` bucket: *"Still confirming — we haven't lost your payment. Open the
transaction on the explorer before trying again, so you don't pay twice."*

**Result:** "unknown" and "failed" are different states in the type system
(`ReceiptProgress`, `FriendlyError.code`), not two renderings of the same exception.

### 6. Getting test funds is the hardest step in the whole setup (time cost: not measured)

**What broke.** A freshly generated wallet — `cast wallet new`, exactly what the
`.env.example` comment tells a contributor to do — is **rejected by the web faucet**.

**Root cause.** The web faucet gates on the **recipient** address holding roughly 0.0001 ETH
or 1 USDT or 1 USDC **on Ethereum mainnet**. Because the check is on the recipient rather
than the requester, there is no way to route around it: you cannot claim to a funded address
and forward, since the fresh address is the one being checked. A brand-new testnet key is
therefore unfundable by that route. Separately, the website's tUSD8 path requires a Trellis
Wallet email login and yields **1 tUSD8 per 24 h**, sharing a single 24-hour limit with the
rest of the app — enough to read a balance, not enough to exercise a 200.00 hold.

The Discord `/faucet <address>` route is the practical path. Its reported amounts
(1 tQDAY + 5 tUSD8, once per account and per address) are **UNVERIFIED** here — that route
was not exercised during this write-up, so the numbers come from the challenge's own
instructions rather than from a claim I can stand behind.

**What I did.** Documented both routes and the mainnet-balance gate in
`docs/AEVUM.md`, and made `pnpm check:network <address>` print both balances with a
pointer to the right faucet for whichever one is zero. The error path is covered too:
`humanizeTxError` distinguishes "no tQDAY for gas" (faucet link) from "not enough tUSD8"
(Discord faucet), because they are different problems with different fixes and a user who
conflates them waits for the wrong thing.

**Result:** the fund-acquisition step is a documented two-source procedure with a known
gate, instead of a dead end that reads as "the faucet is broken".

### 7. Contract verification: right explorer, wrong default verifier (time cost: not measured)

**What broke.** `forge verify-contract` failing on chain 44005, with the repository's own
`docs/DEPLOYMENTS.md` carrying "endpoint not yet confirmed" as a standing to-do and
`.env.example` shipping empty `VERIFIER_URL` / `VERIFIER_API_KEY` placeholders.

**Root cause.** Foundry's default verifier is Sourcify, and **Sourcify does not support
chain 44005**, so omitting `--verifier` fails before the explorer is ever contacted. The
explorer is Blockscout (v6.9.2-beta), which exposes both an Etherscan-compatible API at
`/api` and a native one at `/api/v2`, and it ignores the `apikey` parameter — so no real API
key is needed, which is itself non-obvious when every tutorial demands one.

**What I did.** Recorded the working invocation in `docs/DEPLOYMENTS.md`:

```bash
forge verify-contract <ADDR> contracts/src/PreAuthVault.sol:PreAuthVault \
  --chain 44005 --verifier blockscout \
  --verifier-url https://explorer-test.qday.info/api/ --watch
```

**Result:** verification is a documented one-liner rather than an open question, and the
`--verifier blockscout` flag is the whole difference.

### 8. Declaration emit across pnpm symlinks (TS2742) (time cost: not measured)

**What broke.** `pnpm build` for `@aevum/sdk` failing with TS2742 — "the inferred type of
X cannot be named without a reference to …" — on the chain definition and on both client
factories. The app then could not consume the package.

**Root cause.** pnpm's symlinked `node_modules` layout. When TypeScript emits a `.d.ts` for
an *inferred* return type that lives inside a symlinked dependency, it cannot write a path
that resolves from the consumer's side.

**What I did.** Annotated the types that cross the package boundary instead of letting them
be inferred: `export const aevumTestnet: Chain`, and explicit
`PublicClient<HttpTransport, Chain>` / `WalletClient<HttpTransport, Chain, Account>` return
types on the client factories. Each annotation carries a comment saying it is load-bearing,
so it survives the next tidy-up. A related ordering constraint fell out of the same work:
`pnpm typecheck` fails in a fresh clone with `Cannot find module '@aevum/sdk'` until the SDK
has been built, so `pnpm build` (or one `pnpm dev`) comes first — now in the pre-flight
checklist in `AGENTS.md`.

**Result:** `pnpm --filter @aevum/sdk build` then `pnpm typecheck` passes clean across all
three workspace projects.

### 9. Browser-wallet tooling drags in connectors for other chains (time cost: not measured)

**What broke.** `next build` failing on unresolved modules nobody had imported —
`@x402/core/client`, `@x402/evm`, `pino-pretty`,
`@react-native-async-storage/async-storage`.

**Root cause.** Not an Aevum problem, but it lands on anyone building an Aevum front end
with the standard stack. RainbowKit imports the `wagmi/connectors` barrel, which pulls in
the Base Account connector, which pulls `@coinbase/cdp-sdk`, whose payment helpers import
those packages as *optional* peers that nobody installs. Webpack still tries to resolve
them. The React-Native storage backend and pino's pretty-printer arrive the same way.

**What I did.** Aliased the unreachable modules to `false` (webpack) and to an empty module
(turbopack) in `app/next.config.ts`, with a comment naming each one's origin and an explicit
instruction to delete the list once the upstream barrel import goes away. Our only chain is
Aevum, so the Base Account connector is dead weight by definition.

**Result:** `next build` resolves, and the workaround is documented well enough to remove
rather than inherit.

## What worked well

- **The RPC is quick and it does not throttle.** 1 gwei `eth_gasPrice`, a 7 wei
  `baseFeePerGas`, a 30,000,000 gas limit, and roughly one-second blocks make the
  write-test loop pleasant. JSON-RPC **batching** works, and 60 concurrent requests
  produced no `429`, no `Retry-After` and no rate-limit headers.
- **EIP-1559 is actually live.** `baseFeePerGas` is present in block headers,
  `eth_feeHistory` works, and `eth_maxPriorityFeePerGas` answers `0x3b9aca00` (1 gwei)
  without erroring. Type-2 transactions are the majority on chain. Letting the client
  estimate just works — no legacy-pricing special case was needed.
- **Namespaces are generous for a testnet.** `zkevm_*`, `debug` and `trace` are all
  enabled, which is more introspection than most hosted testnets give you, and
  `web3_clientVersion` reports the exact build
  (`cdk-erigon/2.0-qday-v2.61.19-validium-696f273f…/linux-amd64/go1.21.5`).
- **Server-side filters work**, so the absence of a WebSocket is a smaller problem than it
  first looks.
- **The node names unknown opcodes.** `invalid opcode: TLOAD` rather than a generic
  execution failure is what made entry 2 answerable by probe instead of by trial
  deployment.
- **The explorer verifies source without an API key.** Once the right `--verifier` is
  passed, it is friction-free.
- **tUSD8 is a well-understood design.** It is a Circle FiatToken-family contract, so
  EIP-2612 `permit` and EIP-3009 `transferWithAuthorization` are both available — we
  confirmed `nonces` and `authorizationState` respond on the live token. That is a real gift
  for a payments build: gasless authorize is a roadmap item, not a research project.

## What would make building easier

Concrete asks, in the order they would have saved us the most time.

- **Document the `eth_getLogs` maximum block range (it is 1000), and make an unbounded
  request an error rather than an empty array.** The range limit is fine and discoverable
  from its error message. The silent `{"result":[]}` for a request with no `fromBlock` /
  `toBlock` is the actively dangerous behaviour: it is indistinguishable from "this contract
  has no events", and an indexer built against it will look correct and be empty. Returning
  `-32000 "fromBlock and toBlock required"` would cost nothing and prevent a class of silent
  data loss.
- **Publish a WebSocket endpoint, or state the supported polling pattern.** If
  `eth_subscribe` is not coming, say so in the network documentation next to the RPC URL,
  and recommend `eth_newFilter` + `eth_getFilterChanges` for the live tail with a stated
  filter idle-expiry, plus a recommended polling interval. Every builder on this chain is
  currently rediscovering this independently, and the ones who guess a `ws://` URL will ship
  a UI that silently never updates.
- **State which EVM version the validium supports, for execution *and* for the prover.** We
  established by probe that Shanghai executes (`PUSH0` works) and Cancun does not (`TLOAD`,
  `TSTORE`, `MCOPY`, `BLOBBASEFEE` are rejected). One sentence in the docs — ideally
  distinguishing what `eth_call` accepts from what the prover accepts, since those can
  differ and only one of them is probeable — would let everyone pick a `solc`
  `evm_version` with confidence instead of defensively targeting `paris`.
- **Document the faucet, including its gate and its real rate limits.** The web faucet's
  requirement that the **recipient** hold ~0.0001 ETH / 1 USDT / 1 USDC on Ethereum mainnet
  is the single biggest obstacle to a new contributor, it is not stated on the faucet page,
  and it cannot be worked around because the check is on the recipient. Please document it,
  and consider a path that does not require mainnet assets to get testnet tokens. Also
  document the tUSD8 amounts and limits per route: 1 tUSD8 / 24 h via the website (behind a
  Trellis Wallet email login, sharing one 24-hour limit with the app) is not enough to
  exercise a realistic hold, and the Discord route's amounts are not written down anywhere
  official.
- **Verify tUSD8 on the explorer.** The challenge's own token is unverified at
  `0x456569838f1d43009A91ebA4263147Afd7233483`, so builders cannot read the source of the
  asset every submission is built on, and must call selectors blind or trust a third-party
  claim about which FiatToken version it forks. Verifying it — and publishing the
  implementation address behind the proxy, together with who holds `owner()`,
  `blacklister()` and `masterMinter()` and under what policy they would be used on
  testnet — would let builders reason about the asset's admin surface instead of
  reverse-engineering it. Documenting `forge verify-contract --verifier blockscout
  --verifier-url https://explorer-test.qday.info/api/` in the official docs would also save
  everyone the Sourcify dead end.
- **One minor packaging note.** Cloudflare returns 403 to requests with a `Python-urllib/*`
  User-Agent, while `curl`, `requests`, `axios`, `undici` and `Go-http-client` all pass. A
  future helper script written with `urllib` will look like an outage. Either allow it or
  mention it.

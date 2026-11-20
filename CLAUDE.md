# CLAUDE.md

Working context for this repo. Read before editing.

## What this is

A submission for **Aevum Builder Challenge #1** — a stablecoin payment app on
the **Aevum testnet** (official testnet of QDay.io) using **tUSD8**.
Deadline **11 Dec, 08:00 UTC**. Judging 12–14 Dec, Demo Day 15 Dec.

**Product (locked 20 Nov): `Hold8` — authorize / capture / void for tUSD8.**
The card-rail primitive stablecoins lack. A payer escrows a hold with a
mandatory expiry; the merchant captures part or all of it; everything
un-captured returns to the payer on void, close or expiry. On top sits a scoped
agent mandate (per-capture cap, cumulative cap, hard expiry, instant
revocation). Agent is a **deterministic** TypeScript worker, not an LLM.

Read `docs/SPEC-PREAUTH.md` before touching `contracts/` — it holds the state
machine, storage layout, invariants and the full revert matrix. Rationale for
choosing this over the crowded invoice/paylink/streaming space is in
`docs/IDEAS.md`.

## Hard facts — do not "fix" these

- Chain ID **44005**, RPC `https://rpc-test.qday.info`, explorer
  `https://explorer-test.qday.info`.
- **tUSD8 has 6 decimals**, at `0x456569838f1d43009A91ebA4263147Afd7233483`.
  Never `parseEther` a tUSD8 amount. Use `tusd8()` / `formatTusd8()` from
  `@aevum/sdk`.
- Gas is **tQDAY** (18 decimals), a separate balance from tUSD8.
- **No public WebSocket.** No `eth_subscribe`. Poll `eth_getLogs`.
- The node is **cdk-erigon validium** (Polygon CDK family). Contracts compile
  with `evm_version = "paris"` — see the comment in `contracts/foundry.toml`.
  Avoid `TSTORE`/`TLOAD`, `MCOPY`, `BLOBBASEFEE`, and
  `ReentrancyGuardTransient`.

Re-verify anything above with `pnpm check:network` rather than trusting docs.

## Conventions

- **Solidity**: custom errors not `require` strings; `forge fmt` before commit;
  every external function gets a test including its revert paths; fuzz the
  amount/time arguments.
- **TypeScript**: strict, no `any`; chain/token constants come from
  `@aevum/sdk`, never re-literalled in a component.
- **Errors surfaced to users** go through `humanizeTxError()`. Raw hex never
  reaches a toast — judging criterion 1 is explicit about plain-language errors.
- **Every mutating action renders an explorer link** (`explorer.tx(hash)`) —
  criterion 2 scores visible on-chain proof.
- Secrets live in `.env` only. `.env` is gitignored; `.env.example` is the spec.

## Commands

```bash
pnpm install
pnpm check:network [address]   # preflight: asserts chain id + token decimals
pnpm build:contracts           # forge build --sizes
pnpm test:contracts            # forge test -vv
pnpm fmt:contracts             # forge fmt
pnpm typecheck                 # tsc --noEmit across workspaces
pnpm dev                       # Next.js app
```

**The Foundry root is the repository root, not `contracts/`.** `foundry.toml`
lives at the top and points `src`/`test`/`script`/`out` into `contracts/`. That
is deliberate: `forge install` writes to `./lib`, and the OpenZeppelin
remapping reads from `./node_modules`, so both have to sit under the Foundry
root. Run `forge` commands from the repo root with no `--root` flag.

`forge-std` is a git submodule (`lib/forge-std`) — clone with
`--recurse-submodules`. OpenZeppelin comes from npm, so **`pnpm install` must
run before `forge build`**.

## Rules from the challenge that affect how we work

- **All code must be written inside the build window (16 Nov – 11 Dec).** The
  git history is the evidence. Commit in small, real increments; never squash
  the whole project into one commit.
- Testnet and test tokens only.
- Repo must stay public, clean, readable, and MIT licensed.
- No malicious code; no attacking the platform or other participants.

## Judging — what to optimise for

Full mapping in `docs/SUBMISSION.md`. The criteria that actually separate
submissions: **originality** (the invoice/paylink/streaming space is already
crowded — see the landscape scan in `docs/IDEAS.md`), **safety controls**
(spend caps, expiry, revocation, approval step — cheap to build, rarely done),
and **ecosystem reuse** (that's what `packages/aevum-sdk` is for).

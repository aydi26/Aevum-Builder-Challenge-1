# AGENTS.md

Working context for this repo. Read before editing. This is the shared file —
this is the single working-context file for the repository, so corrections
belong in this file and not in a copy.

## What this is

A submission for **Aevum Builder Challenge #1** — a stablecoin payment app on
the **Aevum testnet** (official testnet of QDay.io) using **tUSD8**.
Deadline **11 Dec, 08:00 UTC**. Judging 12–14 Dec, Demo Day 15 Dec.

**Product (locked 20 Nov): `Fiducia` — authorize / capture / void for tUSD8.**
The card-rail primitive stablecoins lack. A payer escrows a hold with a
mandatory expiry; the merchant captures part or all of it; everything
un-captured returns to the payer on void, close or expiry. On top sits a scoped
agent mandate (per-capture cap, cumulative cap, hard expiry, instant
revocation). Agent is a **deterministic** TypeScript worker, not an LLM.

Read `docs/SPEC-PREAUTH.md` before touching `contracts/` — it holds the state
machine, storage layout, invariants and the full revert matrix. Rationale for
choosing this over the crowded invoice/paylink/streaming space is in
`docs/IDEAS.md`.

**How to pitch it, as of 27 Nov.** Lead with the **hold lifecycle** — escrowed
hold, mandatory expiry, partial capture, everything un-captured returning on
void/close/expiry. Present the **agent mandate as the safety control governing
who may capture a hold**, never as the headline: no other Challenge #1
submission implements authorize/capture/void and partial capture appears
nowhere, while scoped agent mandates are the most crowded cluster in the field.
The hold state machine itself is **not** novel in the wider ecosystem — Base's
Commerce Payments Protocol shipped an audited one in March 2025 — so say that
plainly and early. The corrected originality claim, the differentiators that
survive scrutiny, and what the 20 Nov scan actually covered are all in the
correction block at the top of `docs/IDEAS.md`. Do not restore the old "nothing
does auth/capture/void" framing.

## Hard facts — do not "fix" these

- Chain ID **44005**, RPC `https://rpc-test.qday.info`, explorer
  `https://explorer-test.qday.info`.
- **tUSD8 has 6 decimals**, at `0x456569838f1d43009A91ebA4263147Afd7233483`.
  Never `parseEther` a tUSD8 amount. Use `tusd8()` / `formatTusd8()` from
  `@aevum/sdk`.
- Gas is **tQDAY** (18 decimals), a separate balance from tUSD8.
- **No public WebSocket.** No `eth_subscribe` — it answers `notifications not
  supported`. Poll `eth_getLogs`, **max range 1000 blocks**, and always set
  `fromBlock`/`toBlock`: omitting them returns an empty array with no error.
  `eth_newFilter` / `eth_getFilterChanges` do work for the live tail.
- The node is **cdk-erigon validium** (Polygon CDK family). Contracts compile
  with `evm_version = "paris"` — see the comment at the top of `foundry.toml`.
  Avoid `TSTORE`/`TLOAD`, `MCOPY`, `BLOBBASEFEE`, and
  `ReentrancyGuardTransient`; all four are rejected by the node and we verified
  it. `PUSH0` is fine (Shanghai is live), so `paris` is belt-and-braces for the
  prover path rather than a workaround.
- **EIP-1559 is live.** `baseFeePerGas` is in the block header (7 wei),
  `eth_feeHistory` works, `eth_maxPriorityFeePerGas` returns 1 gwei, type-2 is
  the majority on chain. Let the client estimate; do not hardcode legacy pricing.

Re-verify anything above with `pnpm check:network` rather than trusting docs.
Measurements and the probes behind them are in `docs/AEVUM.md`; what each one
cost is in `docs/FRICTION-LOG.md`.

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
- **Never write a number you did not measure.** No invented addresses, hashes,
  gas figures, test counts or quoted log lines anywhere in the repo. If it is not
  deployed or not measured, write "not yet deployed" or "not measured".
  `llms.txt` and `README.md` are judge-facing and are held to this strictly.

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

`pnpm typecheck` fails in a fresh clone with `Cannot find module '@aevum/sdk'`
until the SDK has been built. Run `pnpm build` (or `pnpm dev` once) first.

## Before reporting work as done

Run all five, in this order, and quote the real output. A step that was skipped
is a step that failed.

```bash
pnpm check:network             # chain 44005 + tUSD8 decimals still as documented
pnpm fmt:contracts             # or `pnpm fmt:check` if you only want the diff
pnpm test:contracts            # forge test -vv — every test, including reverts
pnpm build                     # builds @aevum/sdk; typecheck needs it
pnpm typecheck                 # tsc --noEmit across all three workspaces
```

**On Windows, `forge fmt --check` reports every line of every `.sol` file as
changed.** That is a line-ending artifact, not a formatting problem: git is
configured `core.autocrlf = true`, so the working copy is CRLF, while
`.editorconfig` declares `end_of_line = lf`. CI runs on Linux and is unaffected.
Do not "fix" it by reformatting the contracts — that would rewrite every file.
Judge formatting from CI, or from `git diff` after `pnpm fmt:contracts`.

Then check:

- [ ] No new number, address or transaction hash appears anywhere without a
      command or a linked source behind it.
- [ ] Every new external function has a test for its happy path **and** each of
      its revert paths, and the revert matrix in `docs/SPEC-PREAUTH.md` and the
      per-method revert list in `llms.txt` both still match the contract.
- [ ] `git status` is clean of stray artifacts (`contracts/out/`, `dist/`,
      `.next/` are gitignored; `foundry.lock` churn should not be committed
      unless the dependency actually changed).
- [ ] Commits are small, conventional, and inside the build window
      (16 Nov – 11 Dec). Never squash the project into one commit.

## Verify a deployment

Deploying is not finished until an outsider can confirm it from the chain.
Addresses go in `docs/DEPLOYMENTS.md`, `README.md` and `.env`, and all three
have to agree.

```bash
# 1. the address has code
cast code <VAULT> --rpc-url https://rpc-test.qday.info | head -c 20

# 2. it is wired to the right token, with the right decimals
cast call <VAULT> 'token()(address)' --rpc-url https://rpc-test.qday.info
#   -> 0x456569838f1d43009A91ebA4263147Afd7233483
cast call 0x456569838f1d43009A91ebA4263147Afd7233483 'decimals()(uint8)' \
  --rpc-url https://rpc-test.qday.info      # -> 6

# 3. the safety parameters are what the docs claim
cast call <VAULT> 'maxHoldDuration()(uint64)' --rpc-url https://rpc-test.qday.info
#   -> 2592000  (30 days)

# 4. it is solvent and its counters are readable without an indexer
cast call <VAULT> 'solvency()(uint256,uint256,bool)' --rpc-url https://rpc-test.qday.info
cast call <VAULT> 'stats()' --rpc-url https://rpc-test.qday.info

# 5. verify the source — note `--verifier blockscout`; Foundry's default is
#    sourcify, which does not support chain 44005
forge verify-contract <VAULT> contracts/src/PreAuthVault.sol:PreAuthVault \
  --chain 44005 --verifier blockscout \
  --verifier-url https://explorer-test.qday.info/api/ --watch
```

Then record, in `docs/DEPLOYMENTS.md`: the address, the deploy transaction hash,
the UTC timestamp, and **the git commit it was built from** — that last one is
what makes a redeploy diffable. Paste the explorer links, and confirm each one
actually loads before publishing it. A stale or 404 address in the README reads
as a broken submission.

## Working in parallel

Several tracks are usually open at once. Two rules keep them from stepping on
each other:

- **Respect file ownership.** `contracts/**`, `packages/**`, `app/**` and
  `.github/**` each belong to whoever is building them for the duration of a
  change; documentation and `llms.txt` are edited by the docs track. A change
  that spans two of those is a change that wants two commits.
- **Branch from the feature branch you are extending, not from `main`.** If the
  thing you need does not exist on `main` yet, branching there gets you a tree
  that cannot compile.

And one rule about the facts themselves:

- **Do not edit the hard facts above without a measurement.** Those values were
  read off the node, not copied from documentation. If one looks wrong, run
  `pnpm check:network`, or the matching `cast` / `curl` probe recorded in
  `docs/AEVUM.md`, and change the fact *and* its measurement together.

Worth reading before a first change: `docs/SPEC-PREAUTH.md` (the contract's
contract), `docs/AEVUM.md` (what the chain actually does), `docs/FRICTION-LOG.md`
(what already went wrong, so it does not go wrong twice), and `llms.txt` (the
machine-readable surface, including the full per-method revert matrix — keep it
in step with the ABI).

## Rules from the challenge that affect how we work

- **All code must be written inside the build window (16 Nov – 11 Dec).** The
  git history is the evidence. Commit in small, real increments; never squash
  the whole project into one commit.
- Testnet and test tokens only.
- Repo must stay public, clean, readable, and MIT licensed.
- No malicious code; no attacking the platform or other participants.

## Judging — what to optimise for

Full mapping, with the official weights, in `docs/SUBMISSION.md`. The criteria
that actually separate submissions: **originality** (20 of 100 — and read the
correction block in `docs/IDEAS.md` before writing a word about it: the hold
lifecycle is unclaimed in this challenge, the state machine is not novel in the
wider ecosystem, and the agent mandate is the most crowded cluster in the
field), **safety controls** (spend caps, expiry, revocation, approval step —
cheap to build, rarely done), and **ecosystem reuse** (that's what
`packages/aevum-sdk` and `docs/FRICTION-LOG.md` are for).

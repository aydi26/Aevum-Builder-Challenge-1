# Contributing

This is the Aevum Builder Challenge #1 submission for **Fiducia** —
authorize / capture / void for tUSD8 on the Aevum testnet. The repo is public
and MIT licensed; patches and bug reports are welcome.

Deeper working context lives in [`AGENTS.md`](AGENTS.md), the state machine and
revert matrix in [`docs/SPEC-PREAUTH.md`](docs/SPEC-PREAUTH.md).

## Prerequisites

- **Node 22.13+** and **pnpm 11**. `corepack enable pnpm` is the easiest way to
  get the right pnpm — `package.json#packageManager` pins it.

  Note that `package.json#engines` says `>=20`, but the real floor is **22.13**:
  pnpm 11 imports `node:sqlite` and dies on Node 20 with
  `ERR_UNKNOWN_BUILTIN_MODULE`. CI runs Node 24.

  The pinned `pnpm@11.12.0` is also flagged by pnpm as a broken release
  (`ERR_PNPM_BROKEN_PNPM_RELEASE` — the `@pnpm/exe` build shipped without a
  binary), so some installers refuse it. corepack is unaffected because it
  fetches the `pnpm` npm package instead.
- **Foundry** — `curl -L https://foundry.paradigm.xyz | bash && foundryup`
- **git with submodules** — `lib/forge-std` is a submodule:

  ```bash
  git clone --recurse-submodules <repo-url>
  # already cloned without it?
  git submodule update --init --recursive
  ```

- A `.env`, copied from [`.env.example`](.env.example). `.env.example` is the
  spec; `.env` is gitignored and CI fails hard if it is ever tracked. Testnet
  keys only — generate one with `cast wallet new`.

You do **not** need tQDAY or tUSD8 to build and test; you need them to deploy or
run the app against the chain. Faucet: <https://faucet.qday.info/en>.

## Setup

```bash
pnpm install        # must run before any forge command (see below)
pnpm check:network  # preflight: asserts chain id 44005 + tUSD8 decimals == 6
```

### `pnpm install` precedes `forge build`

Not a style preference. OpenZeppelin is consumed through a remapping in
`foundry.toml` that reads out of `./node_modules`, so a `forge build` on a repo
that has not been installed fails to resolve imports.

For the same reason **the Foundry root is the repository root, not
`contracts/`**: `forge install` writes to `./lib` and the remapping reads from
`./node_modules`, so both have to sit under the Foundry root. `foundry.toml`
lives at the top and points `src`/`test`/`script`/`out` into `contracts/`.
Run `forge` from the repo root with no `--root` flag.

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

Before pushing, the short version of what CI will do to you:

```bash
forge fmt && forge test -vv && pnpm typecheck
pnpm --filter @aevum/sdk build && pnpm --filter @aevum/app build
```

## Hard facts — do not "fix" these

- Chain ID **44005**, RPC `https://rpc-test.qday.info`, explorer
  `https://explorer-test.qday.info`.
- **tUSD8 has 6 decimals**, at `0x456569838f1d43009A91ebA4263147Afd7233483`.
  Never `parseEther` a tUSD8 amount — use `tusd8()` / `formatTusd8()` from
  `@aevum/sdk`. The 10^12 mistake is the most common bug in this challenge.
- Gas is **tQDAY** (18 decimals), a separate balance from tUSD8.
- **No public WebSocket.** No `eth_subscribe`; poll `eth_getLogs`.
- The node is **cdk-erigon validium**, so contracts target
  `evm_version = "paris"`. Avoid `TSTORE`/`TLOAD`, `MCOPY`, `BLOBBASEFEE` and
  `ReentrancyGuardTransient`.

Re-verify any of the above with `pnpm check:network` rather than trusting docs.

## Conventions

**Solidity** — custom errors, not `require` strings. `forge fmt` before commit
(CI runs `forge fmt --check`). Every external function gets a test, including
each of its revert paths. Fuzz the amount and time arguments.

**TypeScript** — strict, no `any`. Chain and token constants come from
`@aevum/sdk`; never re-literal an address or a decimals value in a component.

**Errors** — anything a user can see goes through `humanizeTxError()`. Raw hex
must never reach a toast.

**Explorer links** — every mutating action renders `explorer.tx(hash)`.

**Secrets** — `.env` only, never a committed file, never a test fixture.

**Line endings** — `.gitattributes` forces LF for `*.sol`, because `forge fmt
--check` rejects CRLF and Windows checkouts would otherwise fail CI on files
nobody edited.

## Branches and commits

Branch off `main` as `<type>/<short-slug>`, e.g. `feat/capture-partial`,
`ci/pipeline-hardening`, `docs/architecture-diagram`.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(contracts): partial capture with cumulative cap check
fix(app): format tUSD8 with 6 decimals in the hold list
test(contracts): fuzz void after expiry
ci: report coverage, gas and sizes in the job summary
docs: add CONTRIBUTING
build: pin forge-std to v1.17.0
chore: tidy scratch files
```

Types in use: `feat`, `fix`, `test`, `docs`, `ci`, `build`, `chore`, `refactor`,
`perf`. Scope is optional and is usually `contracts`, `sdk`, `app` or `agent`.

**Commit in small, real increments and do not squash history.** All code for
this submission must be written inside the build window (16 Nov – 11 Dec) and
the git history is the evidence; one giant commit reads as an import, not as
work. Do not rewrite or force-push `main`.

## Pull requests

Open against `main`. The
[PR template](.github/pull_request_template.md) asks for what changed, why, how
it was tested (paste the `forge test` output), which judging criteria it moves,
and explorer links for anything that touched the chain. Fill it in — it is also
the raw material for the submission write-up.

CI must be green: repo hygiene, `forge fmt --check`, `forge build --sizes`,
`forge test` (fuzz runs raised to 1024 under the `ci` profile), coverage and gas
reports, workspace typecheck, and a real `next build`. Slither runs as advisory
static analysis and publishes to the Security tab.

## Reporting things

- Bugs → [bug report](.github/ISSUE_TEMPLATE/bug_report.md).
- Friction with Aevum/QDay itself → [friction log](.github/ISSUE_TEMPLATE/friction_log.md).
  Please file these. Written developer feedback to QDay is part of what this
  submission is judged on, and the entries are only honest if they are written
  at the moment the wall is hit.

## Scope and conduct

Testnet and test tokens only. No malicious code, no attacks on the Aevum/QDay
platform or on other challenge participants. By contributing you agree your
work is released under the repository's [MIT license](LICENSE).

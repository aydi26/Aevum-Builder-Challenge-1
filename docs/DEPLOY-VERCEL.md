# Deploying Fiducia to Vercel

The frontend (`app/`, `@aevum/app`) deploys to Vercel. **GitHub Actions owns
the gate; Vercel only hosts.** Nothing is published until `forge fmt --check`,
`forge build`, `forge test` and `pnpm typecheck` have passed.

The Vercel project does not exist yet. This document is the checklist for
creating it.

---

## 1. Create and link the project

From the repository root:

```bash
npm install --global vercel@latest
vercel login
vercel link          # pick / create the project, scope it to the right team
```

`vercel link` writes `.vercel/project.json`, which contains the two ids the
workflow needs. `.vercel/` is gitignored (see `.gitignore`) — **do not commit
it**.

### Project settings to set in the dashboard

| Setting | Value | Why |
| --- | --- | --- |
| **Root Directory** | `app` | The Next.js app is not at the repository root. Vercel resolves `vercel.json`, `package.json` and `engines.node` from here. |
| **Framework Preset** | Next.js | Also pinned in `app/vercel.json`. |
| **Node.js Version** | leave at default | Overridden by `engines.node` in `app/package.json` — see §4. |
| **Install Command** | leave blank | Comes from `app/vercel.json`. |
| **Build Command** | leave blank | Comes from `app/vercel.json`. |

Everything else lives in `app/vercel.json` and is version-controlled:

```
installCommand   pnpm install --frozen-lockfile
buildCommand     pnpm --filter "@aevum/app..." build
ignoreCommand    bash ../scripts/vercel-ignore-build.sh
```

The trailing `...` in `--filter "@aevum/app..."` means "and its dependencies",
so pnpm builds `@aevum/sdk` first and `@aevum/app` second, in topological
order. Without it the build fails: `@aevum/app` imports `@aevum/sdk` from its
compiled `dist/`, which does not exist in a fresh clone.

`pnpm install --frozen-lockfile` resolves the workspace root by walking up from
the Root Directory, so it installs all three workspace projects even though it
runs inside `app/`.

---

## 2. Disable Vercel's git integration

`app/vercel.json` sets:

```json
"git": { "deploymentEnabled": false }
```

This is deliberate. With it on, every push produces **two** deployments: one
from Vercel's own git integration and one from
`.github/workflows/deploy.yml`. Worse, the Vercel-side one does not wait for
the contract tests, so a broken commit can be live before CI goes red. Turning
it off makes GitHub Actions the single deployer.

Consequence worth knowing: `ignoreCommand` only runs for builds Vercel itself
initiates. With the git integration off it never fires on a push — it is there
for the dashboard's **Redeploy** button. The real change-detection gate is the
`changes` job in the workflow, which diffs
`app packages pnpm-lock.yaml pnpm-workspace.yaml package.json` and outputs
`true` whenever it cannot find a usable base commit. Both the script and the
job prefer an unnecessary build over a silently skipped deploy.

Note the inverted exit-code contract in `scripts/vercel-ignore-build.sh`:
**exit 0 = skip, exit 1 = build.** That is Vercel's convention.

---

## 3. GitHub Actions secrets

Three secrets, all from the repository root after `vercel link`:

```bash
gh secret set VERCEL_TOKEN        # create at https://vercel.com/account/tokens
gh secret set VERCEL_ORG_ID       # .vercel/project.json -> "orgId"
gh secret set VERCEL_PROJECT_ID   # .vercel/project.json -> "projectId"
```

Read the ids out of the linked project rather than retyping them:

```bash
node -e 'const p=require("./.vercel/project.json");console.log(p.orgId);' | gh secret set VERCEL_ORG_ID
node -e 'const p=require("./.vercel/project.json");console.log(p.projectId);' | gh secret set VERCEL_PROJECT_ID
```

Scope `VERCEL_TOKEN` to the one team that owns this project. It can deploy, and
it can read every environment variable in scope.

Preview deploys are additionally gated on
`github.event.pull_request.head.repo.full_name == github.repository`: a pull
request from a fork receives no secrets, so the job is skipped rather than left
to fail with a confusing authentication error.

---

## 4. Node version

There is **no `nodeVersion` key in `vercel.json`.** The Node version comes from
`engines.node` in the manifest inside the Root Directory, so it is declared in
`app/package.json`:

```json
"engines": { "node": "24.x" }
```

It is *not* declared at the repository root. The root says `">=20"`, which
Vercel resolves to its newest supported major (26.x today) — and Corepack is
not distributed with Node 25+, which breaks the fallback in §6. Pinning `24.x`
in `app/package.json` keeps the builder on the same major as CI
(`pnpm/setup@v3` with `runtime: node@24`) and local development.

---

## 5. Environment variables

Six variables, all `NEXT_PUBLIC_*`, all inlined into the client bundle at build
time. Add them under **Project → Settings → Environment Variables**.

| Variable | Production | Preview / Development | Varies per environment? |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_AEVUM_CHAIN_ID` | `44005` | `44005` | No — one chain only |
| `NEXT_PUBLIC_AEVUM_RPC_URL` | `https://rpc-test.qday.info` | same | No |
| `NEXT_PUBLIC_AEVUM_EXPLORER_URL` | `https://explorer-test.qday.info` | same | No |
| `NEXT_PUBLIC_TUSD8_ADDRESS` | `0x456569838f1d43009A91ebA4263147Afd7233483` | same | No |
| `NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS` | the deployed vault | **may differ** — a scratch vault for testing | **Yes** |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | 32 hex chars from <https://cloud.reown.com> | optional | Usually shared |

In practice only the vault address genuinely varies: a preview can point at a
throwaway vault while production stays on the announced one.

`app/src/lib/env.ts` validates all six **by format, not merely presence**,
and `next.config.ts` calls it, so a bad value fails `next build` with exit code
1 and a readable list of every problem at once. The rules:

- `NEXT_PUBLIC_AEVUM_CHAIN_ID` must be exactly `44005`.
- the two URLs must be `https://`.
- the two addresses must be 20-byte hex and not the zero address.
- the WalletConnect id must be 32 hex characters.

**Required only in production.** `NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS` and
`NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` may be absent outside production — the
vault is not deployed yet and injected wallets need no project id, so making
them unconditional would block every developer and every preview. Outside
production the four network variables may also be absent, because
`app/src/lib/wagmi.ts` falls back to the verified constants in `@aevum/sdk` and
a bare `git clone && pnpm build` has to keep working. A *missing* value outside
production is a warning and a `degraded` health status; a *wrong* value is
always a hard build failure. When `VERCEL_ENV=production`, all six are
required, so the live configuration is visible in the dashboard rather than
inherited from a compiled-in default.

Do not add secrets here. Everything `NEXT_PUBLIC_*` is readable in the browser.

### Local development

Next.js loads env files from its own project root, which is `app/` — **not**
the repository root. Copy the `NEXT_PUBLIC_*` block out of `.env.example` into
`app/.env.local` (gitignored by the `.env.*` rule).

---

## 6. The pnpm version trap — needs a decision from the lead

**Do not change `pnpm-workspace.yaml` to work around this without discussing
it.** Recorded here because it is a silent divergence, not a build failure.

The repository declares `"packageManager": "pnpm@11.12.0"`, but
`pnpm-lock.yaml` is `lockfileVersion: 9.0`. Vercel picks its pnpm version from
the lockfile version, and its mapping table takes `9.0` to **pnpm 9 or 10** —
no row in that table reaches pnpm 11. So a Vercel-side install runs pnpm 10,
not the pnpm 11 everyone else uses.

That matters because `pnpm-workspace.yaml` uses `allowBuilds:`, which replaced
`onlyBuiltDependencies` and **only exists in pnpm 11**. pnpm 10 ignores the key
silently and therefore blocks all dependency build scripts, so `esbuild` never
compiles its binary and `tsx` stops working. `next build` does not use `tsx`,
so a Vercel-side build still goes green — which is exactly what makes this
worth writing down.

**Why it does not bite us today:** the deploy workflow builds on GitHub Actions
with `pnpm/setup@v3`, which honours `packageManager` and therefore uses pnpm
11. Vercel only receives the prebuilt output via `vercel deploy --prebuilt`.
The divergence appears the moment somebody clicks **Redeploy** in the
dashboard, or re-enables the git integration.

Two fallbacks, if a Vercel-side install ever becomes necessary:

1. Set `ENABLE_EXPERIMENTAL_COREPACK=1` as a project environment variable.
   Corepack then reads `packageManager` and installs pnpm 11. This **requires
   Node pinned to `24.x`** (see §4): Corepack is not distributed with Node 25+,
   and Vercel's default major is 26.x, so without the pin this fails outright.
2. Replace `allowBuilds:` with the pnpm-10-compatible
   `onlyBuiltDependencies: [esbuild]`. This loses the ability to express the
   `false` entries (`bufferutil`, `keccak`, `utf-8-validate`) as explicit
   opt-outs — under `onlyBuiltDependencies` they are simply absent from the
   allowlist, which has the same effect but stops documenting the intent.

---

## 7. What the workflow does

`.github/workflows/deploy.yml`:

| Job | Trigger | Does |
| --- | --- | --- |
| `contracts` | every push to `main`, every PR | `forge fmt --check`, `forge build --sizes`, `forge test -vv` |
| `typecheck` | every push to `main`, every PR | builds `@aevum/sdk`, then `pnpm typecheck` |
| `changes` | every push to `main`, every PR | outputs whether a deployable path changed |
| `preview` | pull requests (same-repo only) | `vercel pull/build/deploy`, smoke-tests `/api/health`, posts a sticky PR comment |
| `production` | push to `main` | the same with `--prod` |

Details that are easy to break:

- Every `vercel` command runs **from the repository root**, never from `app/`.
  Root Directory is a project setting the CLI applies itself; running from
  `app/` makes it look for `app/app`.
- The deploy jobs use `pnpm/setup@v3` with `install: false`. pnpm still has to
  be on `PATH`, because `vercel build` executes our own `installCommand`, which
  invokes pnpm. Without the action the build dies with
  `pnpm: command not found`.
- `VERCEL_GIT_COMMIT_SHA` and `VERCEL_GIT_COMMIT_REF` are passed explicitly to
  the `vercel build` step. Vercel's System Environment Variables are populated
  for Vercel's own builds; with `--prebuilt` the build runs on GitHub's runner
  where they are absent. `next.config.ts` bakes the sha into `APP_COMMIT_SHA`
  so `/api/health` can report it.
- `--archive=tgz` is passed alongside `--prebuilt`, so the output uploads as a
  single tarball and stays under the files-per-deployment limit.

---

## 8. Verifying a deploy

```bash
curl -s https://<deployment-url>/api/health | jq
```

`/api/health` is not a liveness ping. On every request it:

- POSTs `eth_chainId` to the configured RPC under a 2.5 s timeout (Aevum has no
  WebSocket, so this is an HTTPS round trip) and asserts the answer is `44005`;
- `eth_call`s `decimals()` on the tUSD8 address and asserts the answer is `6`;
- reports the commit, build time, environment, region and deployment id;
- reports the tUSD8 and vault addresses, with `preAuthVault: null` while the
  vault is undeployed.

It returns **HTTP 503** when the deploy is actually wrong — RPC unreachable,
chain id mismatch, decimals mismatch, or a misconfigured variable — which is
why the workflow smoke-tests it with `curl --fail`. An undeployed vault is a
`warning` and keeps the endpoint at 200: it is the expected state today and
must not block a deploy.

Making the 6-decimals fact machine-checked matters because it is the single
most expensive mistake available on this chain: `parseEther("1")` is one
million tUSD8. A README can claim 6 decimals; this endpoint proves it.

---

## 9. Security headers

Set on `/(.*)` in `app/vercel.json`: `Strict-Transport-Security`,
`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
`Permissions-Policy` (camera, microphone, geolocation, payment and usb all
disabled) and `Cross-Origin-Opener-Policy: same-origin-allow-popups`.

- **COOP is `same-origin-allow-popups`, not `same-origin`.** WalletConnect and
  injected-wallet flows open a popup and then talk to it through the opener
  reference. `same-origin` severs that reference and connecting a wallet breaks
  with no visible error. Do not tighten it.
- **No `X-XSS-Protection`.** It is obsolete and no current browser honours it.
- **No `Content-Security-Policy` yet.** A correct one needs `connect-src` for
  the Aevum RPC plus WalletConnect's relay and explorer hosts, and `wagmi` /
  RainbowKit inject styles. Shipping a guess would break wallet connection in
  production. It should land as `Content-Security-Policy-Report-Only` first,
  with the report reviewed, before being enforced.
- `/api/health` additionally sends
  `Cache-Control: no-store, max-age=0, must-revalidate`, so no CDN or browser
  can serve a stale "everything is fine".

# Submission checklist — Aevum Builder Challenge #1

**Submission platform:** DoraHacks — https://dorahacks.io/hackathon/qday/detail
**Hard deadline:** 11 Dec, 08:00 UTC (16:00 HKT). Deadlines are firm.
**Judging:** 12–14 Dec. **Demo Day:** 15 Dec, 06:00 UTC — top 5 present 3–5 min live.

---

## 1. Technical deliverables

- [ ] **Public GitHub repo** — ⚠️ **still PRIVATE, and still the one blocking item.** MIT licence present and detected by GitHub (`LICENSE` ✅). Two things have to happen together: flip visibility, **and** make sure `main` is the branch that carries the work — the default branch is what a judge lands on, and the Fiducia rename plus the whole landing page lived only on `feat/landing-sections` for a while. Both are the owner's call.
- [x] **Aevum integration evidence** — vault deployed and source-verified; address, deploy tx and seven seeded holds in `README.md` -> "Testnet deployment"; all 17 transactions in `docs/DEMO-SCRIPT.md`, each checked with `cast receipt` before being written down
- [x] **Live deployment** — hosted at **https://fiducia-aevum.vercel.app**, reading the live vault on chain 44005 with no wallet required. Still satisfied twice over by the runnable-script option: `forge test -vv`, the keyless `cast call` commands in the README, and `contracts/script/{Deploy,SeedDemo,SweepExpired}.s.sol`. It is a **preview** deployment, not production: the env gate in `app/src/lib/env.ts` requires every variable to be explicit in production and `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` is not set. Getting a free id from cloud.reown.com promotes it and restores the mobile QR path.
- [x] **All nine write paths exercised against the deployed app**, each one clicked in the hosted UI with a real wallet and then re-read off the chain. Zero console errors on any route.

  | Action | What the chain says afterwards |
  |---|---|
  | `approve` | allowance granted for exactly the amount asked |
  | `authorize` | #24 `Active` 0.15, #25 0.05, #26 0.12 — payer's balance really drops |
  | `increaseAuthorization` | #26 0.12 → **0.16**, payer −0.04, still one id to settle |
  | `capture` | #24 takes 0.05 of 0.15 and stays `Active` |
  | `captureAndClose` | #26 `Captured` — merchant +0.06, payer +0.10, one transaction, no refund leg |
  | `void` | #24 `Voided` — **0.10 to the payer, 0.00 to the merchant** |
  | `reclaim` | #25 `Reclaimed` after its expiry lapsed, 0.05 to the recorded payer |
  | `grantMandate` | per-capture 0.02, lifetime 0.04, `revoked=false` |
  | `revokeMandate` | `revoked=true` |

  `solvency()` reports `balance == owed == 2.25 tUSD8` after all of it, and the seeded holds #1–#7 are untouched and still in the states the README's table claims. The reclaim test opened its own four-minute hold rather than consuming one of those fixtures — the contract only requires `expiry > now`, so a short-lived hold is a legal way to reach that path without spoiling the demo set.

  One honest note from the run: a top-up needs its own ERC-20 allowance, because `increaseAuthorization` pulls tokens exactly like `authorize` does, and the approve control lives in the "Open a hold" form rather than in the top-up panel. The disabled button says so in plain words — *"The vault is approved for 0.00 tUSD8 of your tUSD8. A top-up pulls tokens exactly like authorize does, so approve at least 0.04 tUSD8 first."* — so nobody is stuck, but it is two visits to the page where one would do.
- [x] All code written **inside the build window** (16 Nov – 11 Dec). Git history is the proof, in small real increments rather than one squashed drop.
- [x] Testnet only, test tokens only — chain 44005 throughout; nothing points at any mainnet, and `Deploy.s.sol` refuses to broadcast if the chain id is not 44005
- [x] No malicious code, no attacks on the platform or other participants

## 2. Documentation & presentation

- [x] README with: problem → prior art → runnable steps → how it works → limitations → roadmap (`README.md` ✅)
- [x] Env var spec (`.env.example` ✅) and testnet addresses table (`docs/DEPLOYMENTS.md` ✅ — real addresses, not placeholders)
- [x] Step-by-step reproduction instructions that actually work on a clean machine — `README.md` → "Try it", starting with the step that needs no keys
- [x] Integration depth doc: how each QDay/Aevum technology is used, API examples, known constraints, roadmap (`docs/AEVUM.md` ✅, `README.md` → "Aevum features used" ✅)
- [x] Machine-readable description so an agent can use the contract from one file (`llms.txt` ✅ — includes the full per-method revert matrix)
- [x] **Written dev feedback to QDay** (`docs/FRICTION-LOG.md` ✅ — nine frictions with root causes, plus concrete asks)
- [x] **Narrated demo video, ~3 min** — cut and ready to upload. Every frame is the real app against chain 44005 (including a live `authorize` of 0.60 tUSD8 and a live partial `capture` of 0.42, hold #23) or real `forge` output; nothing is mocked or re-enacted. The spoken script is the one artifact that has to stay in step with the numbers below — if `pnpm verify` ever fails, the video is wrong too.
- [x] **A judge-facing entry point** — [`JUDGE.md`](../JUDGE.md) at the repository root: the 90-second keyless check, the 10-minute cloned check, the seven criteria mapped to artifacts, and the two claims most worth a reviewer's scepticism stated before they find them.

---

## 3. Judging criteria → where we earn each point

**Weights, from the official challenge page — the total is 100.** Earlier
versions of this file listed eight equal criteria; that was wrong. There are
seven weighted ones, and **originality alone is worth 20**.

| Weight | Criterion | The concrete artifact that answers it |
|---:|---|---|
| **20** | **Innovation & originality** | Must be **non-derivative**. Read the correction block at the top of `docs/IDEAS.md` first: no other Challenge #1 submission implements authorize / capture / void and partial capture appears nowhere, but the hold state machine is **not** novel in the wider ecosystem (Base's Commerce Payments Protocol, March 2025, audited, on mainnet) and scoped agent mandates are the most crowded cluster in this field. Lead with the hold lifecycle; present the mandate as a safety control. State the prior art early — `README.md` → "Prior work". |
| **15** | **UX & presentation** | Responsive desktop/mobile UI, explicit status states (idle → signing → pending → confirmed → failed), plain-language errors mapped from revert reasons via `humanizeTxError`. No raw hex shown to users. |
| **15** | **Technical quality & platform integration** | Foundry suite incl. fuzz + revert tests, `paris` EVM target for the CDK node, resilient receipt handling that distinguishes "unknown" from "failed", chunked `eth_getLogs` with explicit bounds, spend caps enforced in the same code path that moves the money. |
| **15** | **Real-world utility** | A named target user, a business model, and a mainnet roadmap in the README. |
| **15** | **Safety, trust & controls** | Least-privilege scoped permissions, session expiry, spend caps, **instant revocation**, explicit human approval step, on-chain audit trail, no admin function over funds. The agent is deterministic, so there is no prompt-injection surface — say so rather than claiming resistance we never had to build. |
| **10** | **Demo clear & structured** | `docs/DEMO-SCRIPT.md` — a timed, reproducible walkthrough incl. one edge case. Every state change surfaces a **clickable explorer tx link**. |
| **10** | **Comprehensive docs** | `README.md` + `llms.txt` (machine-readable, with the full per-method revert matrix) + `docs/ARCHITECTURE.md` (flowcharts) + `docs/SPEC-PREAUTH.md` + `docs/AEVUM.md` (verified addresses & constraints) + `docs/DEPLOYMENTS.md`. |

**Ecosystem contribution** is not a separate weighted line on the current
challenge page, but it is still worth building and it feeds utility and
technical quality: `packages/aevum-sdk` is a reusable MIT TypeScript SDK for
Aevum (chain def, tUSD8 helpers, resilient receipts, plain-language errors) that
any other builder can `pnpm add`, and `docs/FRICTION-LOG.md` is the written dev
feedback to QDay.

### Safety & controls is the cheapest 15 points and the most often skipped

Spend caps, expiry, revocation and an approval step are a few dozen lines of
Solidity each and they map 1:1 onto a scoring line. Build them in from the
first contract, not as a retrofit.

### Prizes

The challenge page reads **$800 / $500 / $200** for first, second and third.
One competitor README claims a "$1,500 USDT pool". The two do not reconcile and
we have not confirmed either from an authoritative statement, so this is
**UNVERIFIED** — do not quote a prize figure in the submission or the pitch.
Separately the page offers a fast track into the mainnet builder program ahead of
the mainnet launch QDay has signalled for February.

---

## 4. Pre-submit smoke test

Run on a machine that has never seen the repo:

```bash
git clone --recurse-submodules <repo> && cd <repo>
cp .env.example .env     # fill PRIVATE_KEY (testnet key only)
pnpm install             # must precede any forge command — OZ resolves from node_modules
pnpm verify              # asserts every published number against the live chain
pnpm check:network       # confirms chain 44005 + tUSD8 decimals
forge test -vv           # 240 tests; the 9 scenario logs read as English
pnpm build               # builds @aevum/sdk; typecheck depends on it
pnpm typecheck           # clean across all three workspace projects
pnpm dev                 # app boots, connects, shows live chain data
```

Two ordering constraints that bite on a clean machine, both documented in
`AGENTS.md`: `pnpm install` before `forge build`, and `pnpm build` before
`pnpm typecheck` (otherwise the app reports `Cannot find module '@aevum/sdk'`).

If any step needs a human to "just fix it", the docs score drops.

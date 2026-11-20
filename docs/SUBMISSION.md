# Submission checklist — Aevum Builder Challenge #1

**Submission platform:** DoraHacks — https://dorahacks.io/hackathon/qday/detail
**Hard deadline:** 11 Dec, 08:00 UTC (16:00 HKT). Deadlines are firm.
**Judging:** 12–14 Dec. **Demo Day:** 15 Dec, 06:00 UTC — top 5 present 3–5 min live.

---

## 1. Technical deliverables

- [ ] **Public GitHub repo**, clean and readable, MIT licensed (`LICENSE` ✅)
- [ ] **Aevum integration evidence** — deployed contract addresses + explorer links in README
- [ ] **Live deployment** — one of: hosted demo URL, or packaged Docker image, or runnable script
- [ ] All code written **inside the build window** (16 Nov – 11 Dec). Git history is the proof — commit early and often.
- [ ] Testnet only, test tokens only
- [ ] No malicious code, no attacks on the platform or other participants

## 2. Documentation & presentation

- [ ] README with: problem → architecture diagram → core workflows → tech list
- [ ] Env var spec (`.env.example` ✅) and testnet addresses table
- [ ] Step-by-step reproduction instructions that actually work on a clean machine
- [ ] Integration depth doc: how each QDay/Aevum technology is used, API examples, known constraints, roadmap
- [ ] 3–5 min video pitch + demo (required if we reach top 5; record it anyway — it sharpens the narrative)

---

## 3. Judging criteria → where we earn each point

The 8 criteria, and the concrete artifact in this repo that answers each.

| # | Criterion | How we score |
|---|---|---|
| 1 | **UX & presentation** | Responsive desktop/mobile UI, explicit status states (idle → signing → pending → confirmed → failed), plain-language errors mapped from revert reasons. No raw hex shown to users. |
| 2 | **Demo clear & structured** | `docs/DEMO-SCRIPT.md` — a timed, reproducible walkthrough incl. one edge case. Every state change surfaces a **clickable explorer tx link**. |
| 3 | **Comprehensive docs** | `README.md` + `docs/ARCHITECTURE.md` (flowcharts) + `docs/AEVUM.md` (verified addresses & constraints) + `docs/DEPLOYMENTS.md`. |
| 4 | **Innovation & originality** | Must be **non-derivative**. See the landscape scan in `docs/IDEAS.md` — plain invoice/paylink/streaming apps are already crowded. Our differentiator must be an agentic payment primitive. |
| 5 | **Technical quality & platform integration** | Foundry test suite incl. fuzz + revert tests, `paris` EVM target for the CDK node, resilient receipt handling with retries, session keys / spend caps / smart-account patterns implemented idiomatically. |
| 6 | **Real-world utility** | A named target user, a business model, and a mainnet roadmap section in the README (QDay mainnet lands in February — tie the roadmap to it). |
| 7 | **Safety, trust & controls** | Least-privilege scoped permissions, session expiry, spend caps, **instant revocation**, explicit human approval step, on-chain audit trail. Prompt-injection resistance if an LLM agent is in the loop. |
| 8 | **Ecosystem contribution** | `packages/aevum-sdk` — a reusable, MIT-licensed TypeScript SDK for Aevum (chain def, tUSD8 helpers, resilient receipts) that any other builder can `pnpm add`. Plus written dev feedback / bug reports filed to QDay. |

### Criterion 7 is the cheapest to win and the most often skipped

Spend caps, expiry, revocation and an approval step are a few dozen lines of
Solidity each and they map 1:1 onto a scoring line. Build them in from the
first contract, not as a retrofit.

### Reward: fast track into the mainnet builder program ahead of the February mainnet launch.

---

## 4. Pre-submit smoke test

Run on a machine that has never seen the repo:

```bash
git clone <repo> && cd <repo>
cp .env.example .env         # fill PRIVATE_KEY
pnpm install
pnpm check:network            # confirms chain 44005 + tUSD8 decimals
pnpm --filter contracts test  # or: forge test -vvv
pnpm dev                      # app boots, connects, shows live chain data
```

If any step needs a human to "just fix it", the docs score drops.

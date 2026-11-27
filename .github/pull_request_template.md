<!--
Keep this short and factual. The git history of this repo is judged evidence
(all code must be written inside the 16 Nov – 11 Dec build window), so a PR
that explains itself is worth more than a tidy one that does not.
-->

## What changed

<!-- One paragraph. What a reviewer will see in the diff. -->

## Why

<!-- The problem this solves. Link the spec section or issue it comes from,
     e.g. docs/SPEC-PREAUTH.md#void, or "friction log #12". -->

## How it was tested

<!-- Name the tests you added, and paste the run. Delete the blocks that do
     not apply — do not leave an empty fence. -->

<details>
<summary><code>forge test -vv</code></summary>

```text
(paste output here)
```

</details>

<details>
<summary><code>pnpm typecheck</code> / <code>pnpm --filter @aevum/app build</code></summary>

```text
(paste output here)
```

</details>

Manual / on-chain check:

<!-- e.g. "authorized 12.34 tUSD8, captured 5.00, voided the rest" -->

## On-chain evidence

<!-- Required for anything that touches the chain: deploys, migrations, a demo
     run that proves the flow. Judging criterion 2 scores visible on-chain
     proof, so a hash with no link does not count.
     Explorer: https://explorer-test.qday.info -->

| What | Address / tx | Link |
|------|--------------|------|
|      |              |      |

## Judging criteria touched

<!-- Tick what this PR actually moves. The full mapping is the 8-criteria table
     in docs/SUBMISSION.md section 3. -->

- [ ] 1 — UX & presentation (status states, plain-language errors, no raw hex)
- [ ] 2 — Demo clear & structured (explorer links on every state change)
- [ ] 3 — Comprehensive docs
- [ ] 4 — Innovation & originality (non-derivative)
- [ ] 5 — Technical quality & platform integration (tests, fuzz, `paris` target)
- [ ] 6 — Real-world utility (target user, business model, mainnet roadmap)
- [ ] 7 — Safety, trust & controls (caps, expiry, revocation, approval step)
- [ ] 8 — Ecosystem contribution (`packages/aevum-sdk`, upstream feedback to QDay)

## Checklist

- [ ] `forge fmt` run (CI enforces `forge fmt --check`)
- [ ] `forge test` passes locally, including the revert paths of every new external function
- [ ] Amount/time arguments are fuzzed where they exist
- [ ] No secrets: nothing added to `.env`, `.env.example` updated if a new variable was introduced
- [ ] tUSD8 amounts use 6 decimals (`tusd8()` / `formatTusd8()`), never `parseEther`
- [ ] Chain/token constants come from `@aevum/sdk`, not re-literalled
- [ ] Any user-facing error goes through `humanizeTxError()`
- [ ] Docs updated (`README.md`, `docs/`) if behaviour or addresses changed
- [ ] CI is green

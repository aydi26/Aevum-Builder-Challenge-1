# CLAUDE.md

@AGENTS.md

The shared working context for this repository — what it is, the verified chain
facts, the conventions, the commands, the pre-flight checklist and the
deployment verification steps — lives in `AGENTS.md`, so that every tool reads
the same file. Put corrections there, not here.

## Claude Code specifics

- **Do not edit `AGENTS.md`'s hard facts without a measurement.** The chain
  values in it were read off the node, not copied from documentation. If
  something looks wrong, run `pnpm check:network` (or the matching `cast` /
  `curl` probe recorded in `docs/AEVUM.md`) and change the fact *and* the
  measurement together.
- **Run the checklist, don't narrate it.** `AGENTS.md` → "Before reporting work
  as done" is five commands. Run them and quote the real output; never report
  work as complete on the strength of a plausible-looking diff.
- **Use the Foundry root, which is the repository root.** `forge` commands take
  no `--root` flag here. `pnpm install` must run before `forge build`, because
  the OpenZeppelin remapping resolves out of `node_modules`.
- **Respect file ownership when several agents are working.** `contracts/**`,
  `packages/**`, `app/**` and `.github/**` each belong to whoever is building
  them; documentation and `llms.txt` are edited by the docs track. Branch from
  the feature branch you are extending, not from `main`.
- **Prefer `Grep`/`Glob`/`Read` over shelling out** to `grep`, `find` or `cat`.
- Sibling docs worth reading before a first change: `docs/SPEC-PREAUTH.md` (the
  contract's contract), `docs/AEVUM.md` (what the chain actually does),
  `docs/FRICTION-LOG.md` (what already went wrong, so it does not go wrong
  twice), and `llms.txt` (the machine-readable surface, including the full
  per-method revert matrix — keep it in step with the ABI).

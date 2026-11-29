---
name: Bug report
about: Something in Fiducia behaves incorrectly
title: "bug: "
labels: [bug]
---

## What happened

<!-- One or two sentences. -->

## Expected

## Steps to reproduce

1.
2.
3.

## Scope

- [ ] Contracts (`contracts/`)
- [ ] SDK (`packages/aevum-sdk`)
- [ ] App (`app/`)
- [ ] Capture agent
- [ ] CI / tooling

## Error output

<!-- Paste verbatim: revert reason, selector, RPC error, stack trace.
     If a user saw raw hex in the UI, say so — that is a criterion-1 bug in
     humanizeTxError(), not just cosmetic. -->

```text

```

## On-chain context

<!-- Fill in whatever applies. Explorer: https://explorer-test.qday.info -->

- Tx hash / explorer link:
- Contract address:
- Hold id:
- Block number:

## Environment

- Chain: Aevum testnet (44005) <!-- change if not -->
- Branch / commit:
- `forge --version`:
- Node / pnpm:
- Browser + wallet (if app):

## Notes

<!-- Suspected cause, a failing test you already wrote, anything that shortens
     the next person's search. -->

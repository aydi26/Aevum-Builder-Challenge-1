# Deployments — Aevum testnet (chain `44005`)

Keep this file current. Judges check that the addresses in the README actually
exist on the explorer, and a stale address reads as a broken submission.

Explorer: https://explorer-test.qday.info

## Known chain addresses (not ours)

| Name | Address | Notes |
|---|---|---|
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` | ERC-20, 6 decimals, challenge stablecoin |

## Our contracts

| Contract | Address | Deployed (UTC) | Commit | Tx |
|---|---|---|---|---|
| _none yet_ | | | | |

## How to record a deployment

After `forge script ... --broadcast`, the receipt lands in
`contracts/broadcast/<script>/44005/run-latest.json`. Pull the address and tx
hash from there and add a row above, with the **git commit** you deployed from —
that's what makes a redeploy diffable.

```bash
# verify an address is live before you publish it
cast code <address> --rpc-url https://rpc-test.qday.info | head -c 20
```

## Verification

Source verification on the QDay explorer: endpoint not yet confirmed. Set
`VERIFIER_URL` / `VERIFIER_API_KEY` in `.env` once we know it, then:

```bash
forge verify-contract <address> <src>:<Contract> \
  --root contracts --chain-id 44005 \
  --verifier-url $VERIFIER_URL --etherscan-api-key $VERIFIER_API_KEY
```

If the explorer can't verify, publish `contracts/out/<Contract>.sol/<Contract>.json`
(ABI + metadata + compiler settings) in the repo and say so in the README — the
submission asks for "verified source code", and reproducible build settings
satisfy that even without an explorer plugin.

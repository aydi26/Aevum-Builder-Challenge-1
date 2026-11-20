# `@aevum/sdk`

A small, MIT-licensed TypeScript toolkit for building on the **Aevum testnet** —
the official testnet of [QDay.io](https://qday.io). Extracted from our Aevum
Builder Challenge #1 submission so any other builder can reuse it.

Depends on `viem` only. No React, no wallet-connector lock-in.

```bash
pnpm add @aevum/sdk viem
```

## What it gives you

| Export | Why you want it |
|---|---|
| `aevumTestnet` | viem chain definition for chain `44005`, with **no WebSocket entry** (QDay publishes none, and a dead WS transport fails silently). |
| `aevumAddChainParams` | Ready-made EIP-3085 payload for `wallet_addEthereumChain`. |
| `TUSD8`, `tusd8()`, `formatTusd8()` | tUSD8 is **6 decimals, not 18**. These helpers are the fix for the 10^12 bug everyone hits once. |
| `createAevumPublicClient/WalletClient` | Clients pre-configured with RPC retries and a 2s polling interval. |
| `waitForReceiptResilient()` | Keeps polling across receipt timeouts, and distinguishes "still pending" from "reverted" — so your UI never reports a successful payment as failed. |
| `explorer.tx/address/block` | Explorer links, which the challenge judges on directly. |
| `humanizeTxError()` | Turns viem/RPC errors into one plain sentence a first-time user can act on. |

## Usage

```ts
import {
  createAevumPublicClient,
  createAevumWalletClient,
  erc20Abi,
  explorer,
  formatTusd8,
  humanizeTxError,
  TUSD8,
  tusd8,
  waitForReceiptResilient,
} from "@aevum/sdk";

const pub = createAevumPublicClient();

// Read a tUSD8 balance, correctly scaled.
const balance = await pub.readContract({
  address: TUSD8.address,
  abi: erc20Abi,
  functionName: "balanceOf",
  args: ["0xYourAddress"],
});
console.log(`${formatTusd8(balance)} tUSD8`);

// Send 12.50 tUSD8 and survive a laggy receipt.
const wallet = createAevumWalletClient(process.env.PRIVATE_KEY as `0x${string}`);
try {
  const hash = await wallet.writeContract({
    address: TUSD8.address,
    abi: erc20Abi,
    functionName: "transfer",
    args: ["0xRecipient", tusd8("12.50")],
    chain: undefined,
    account: wallet.account!,
  });

  console.log("submitted:", explorer.tx(hash));

  const receipt = await waitForReceiptResilient(pub, hash, {
    onProgress: (p) => p.state === "polling" && console.log(`still pending (${p.attempt})…`),
  });
  console.log("status:", receipt.status);
} catch (err) {
  const friendly = humanizeTxError(err);
  console.error(friendly.title, friendly.hint ?? "");
}
```

## Known constraints on Aevum testnet

- No public WebSocket → no `eth_subscribe`. Watch events by polling `eth_getLogs`.
- The node is `cdk-erigon ... validium` (Polygon CDK family): compile Solidity
  for `evm_version = "paris"` and avoid Cancun-only opcodes
  (`TSTORE`/`TLOAD`, `MCOPY`, `BLOBBASEFEE`).
- Gas is paid in **tQDAY**, which is a different balance from tUSD8. Users will
  hit this; `humanizeTxError` has a dedicated message for it.
- Faucet: 5 tQDAY / 24h at https://faucet.qday.info/en, plus `/faucet <address>`
  in the QDay Discord for 1 tQDAY + 5 tUSD8.

## License

MIT.

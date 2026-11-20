/**
 * Preflight check — run this before every build session and before submitting.
 *
 *   pnpm check:network            # chain + token sanity
 *   pnpm check:network 0xYourAddr # also prints your balances
 *
 * It asserts the facts the whole project is built on (chain id 44005, tUSD8 at
 * 6 decimals) instead of trusting a README. If QDay changes something mid-
 * hackathon, this is what tells us.
 */
import {createPublicClient, formatEther, http, isAddress, type Address} from "viem";

const RPC = process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info";
const EXPLORER = process.env.AEVUM_EXPLORER_URL ?? "https://explorer-test.qday.info";
const TUSD8 = (process.env.TUSD8_ADDRESS ?? "0x456569838f1d43009A91ebA4263147Afd7233483") as Address;

const EXPECTED_CHAIN_ID = 44005;
const EXPECTED_DECIMALS = 6;

const erc20 = [
  {type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{type: "string"}]},
  {type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{type: "uint8"}]},
  {type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{type: "address"}],
    outputs: [{type: "uint256"}],
  },
] as const;

const ok = (m: string) => console.log(`  ✓ ${m}`);
const bad = (m: string) => console.error(`  ✗ ${m}`);

async function main() {
  const failures: string[] = [];
  const client = createPublicClient({transport: http(RPC, {retryCount: 3, timeout: 20_000})});

  console.log(`\nAevum testnet preflight\n  rpc: ${RPC}\n`);

  const chainId = await client.getChainId();
  chainId === EXPECTED_CHAIN_ID
    ? ok(`chain id ${chainId}`)
    : failures.push(`chain id is ${chainId}, expected ${EXPECTED_CHAIN_ID}`);

  const block = await client.getBlockNumber();
  ok(`head block ${block}`);

  const gas = await client.getGasPrice();
  ok(`gas price ${gas} wei`);

  const [symbol, decimals, supply] = await Promise.all([
    client.readContract({address: TUSD8, abi: erc20, functionName: "symbol"}),
    client.readContract({address: TUSD8, abi: erc20, functionName: "decimals"}),
    client.readContract({address: TUSD8, abi: erc20, functionName: "totalSupply"}),
  ]);

  symbol === "tUSD8" ? ok(`token symbol ${symbol}`) : failures.push(`token symbol is ${symbol}, expected tUSD8`);
  decimals === EXPECTED_DECIMALS
    ? ok(`token decimals ${decimals}`)
    : failures.push(`token decimals is ${decimals}, expected ${EXPECTED_DECIMALS} — amount math is wrong somewhere`);
  ok(`total supply ${fmt(supply, decimals)} ${symbol}`);
  ok(`token on explorer: ${EXPLORER}/token/${TUSD8}`);

  const who = process.argv[2] ?? process.env.DEPLOYER_ADDRESS;
  if (who) {
    if (!isAddress(who)) {
      failures.push(`"${who}" is not a valid address`);
    } else {
      const [native, bal] = await Promise.all([
        client.getBalance({address: who}),
        client.readContract({address: TUSD8, abi: erc20, functionName: "balanceOf", args: [who]}),
      ]);
      console.log(`\n  account ${who}`);
      ok(`${formatEther(native)} tQDAY (gas)`);
      ok(`${fmt(bal, decimals)} tUSD8`);
      if (native === 0n) {
        console.log(`\n  → no gas. Claim tQDAY: https://faucet.qday.info/en`);
      }
      if (bal === 0n) {
        console.log(`  → no tUSD8. Use /faucet ${who} in the QDay Discord.`);
      }
    }
  } else {
    console.log(`\n  (pass an address or set DEPLOYER_ADDRESS to also check balances)`);
  }

  if (failures.length) {
    console.error(`\nFAILED:`);
    failures.forEach(bad);
    process.exit(1);
  }
  console.log(`\nAll checks passed.\n`);
}

function fmt(units: bigint, decimals: number): string {
  const d = 10n ** BigInt(decimals);
  const whole = units / d;
  const frac = (units % d).toString().padStart(decimals, "0").slice(0, 2);
  return `${whole.toLocaleString("en-US")}.${frac}`;
}

main().catch((err) => {
  console.error(`\nPreflight could not complete: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

import {formatUnits, parseUnits, type Address} from "viem";

/**
 * tUSD8 — the test stablecoin for the Aevum Builder Challenge.
 *
 * `decimals() == 6`, confirmed on-chain. This is the most common source of
 * 10^12 errors in this challenge: `parseEther("1")` is one MILLION tUSD8.
 * Always go through {@link tusd8} / {@link formatTusd8}.
 */
export const TUSD8 = {
  address: "0x456569838f1d43009A91ebA4263147Afd7233483" as Address,
  symbol: "tUSD8",
  name: "tUSD8",
  decimals: 6,
} as const;

/** Human amount -> base units. `tusd8("12.50") === 12_500_000n` */
export function tusd8(amount: string | number): bigint {
  return parseUnits(String(amount), TUSD8.decimals);
}

/** Base units -> display string, fixed to 2 dp like a real money amount. */
export function formatTusd8(units: bigint, opts: {decimals?: number} = {}): string {
  const raw = formatUnits(units, TUSD8.decimals);
  const dp = opts.decimals ?? 2;
  const n = Number(raw);
  // Keep full precision for dust that would otherwise render as "0.00".
  if (n !== 0 && Math.abs(n) < 10 ** -dp) return raw;
  return n.toLocaleString("en-US", {minimumFractionDigits: dp, maximumFractionDigits: dp});
}

/** `"$12.50 tUSD8"`-style label for UI. */
export function labelTusd8(units: bigint): string {
  return `${formatTusd8(units)} ${TUSD8.symbol}`;
}

/** Minimal ERC-20 surface we actually use. Keeps bundles small and typed. */
export const erc20Abi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{name: "account", type: "address"}],
    outputs: [{name: "", type: "uint256"}],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      {name: "owner", type: "address"},
      {name: "spender", type: "address"},
    ],
    outputs: [{name: "", type: "uint256"}],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      {name: "spender", type: "address"},
      {name: "amount", type: "uint256"},
    ],
    outputs: [{name: "", type: "bool"}],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      {name: "to", type: "address"},
      {name: "amount", type: "uint256"},
    ],
    outputs: [{name: "", type: "bool"}],
  },
  {
    type: "function",
    name: "transferFrom",
    stateMutability: "nonpayable",
    inputs: [
      {name: "from", type: "address"},
      {name: "to", type: "address"},
      {name: "amount", type: "uint256"},
    ],
    outputs: [{name: "", type: "bool"}],
  },
  {type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{name: "", type: "uint8"}]},
  {type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{name: "", type: "string"}]},
  {type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{name: "", type: "uint256"}]},
  {
    type: "event",
    name: "Transfer",
    inputs: [
      {name: "from", type: "address", indexed: true},
      {name: "to", type: "address", indexed: true},
      {name: "value", type: "uint256", indexed: false},
    ],
  },
  {
    type: "event",
    name: "Approval",
    inputs: [
      {name: "owner", type: "address", indexed: true},
      {name: "spender", type: "address", indexed: true},
      {name: "value", type: "uint256", indexed: false},
    ],
  },
] as const;

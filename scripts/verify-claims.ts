/**
 * Re-checks every headline number this repository publishes.
 *
 *   pnpm verify
 *
 * `check:network` asserts the chain facts the project is *built* on. This
 * asserts the facts the project *claims*, which is a different job: a README
 * number that was true when it was written and is false now is worse than no
 * number at all, because it is the one thing a reader has no way to doubt.
 *
 * Everything here is keyless and read-only. Live values come from the public
 * RPC; shape values (how many errors, how many invariants) are counted out of
 * the source in this working tree, so the two can disagree and be caught. The
 * deployed-bytecode size is the sharpest of them: it can only match if the
 * contract on chain 44005 is the one these files compile to.
 *
 * Exits non-zero on any mismatch. Where a claim cannot be checked without a
 * compile, it is reported as SKIP with the command that would make it
 * checkable — never as a pass.
 *
 * Deliberately *not* wired into CI. It is the only check here that depends on
 * a third-party endpoint being up, and a red cross on the repository front page
 * because QDay's RPC blinked would cost more than the green tick is worth. It
 * is a command a reviewer runs, and the README says so in step 0.
 */
import {readFileSync, readdirSync, existsSync} from "node:fs";
import {dirname, join, resolve} from "node:path";

import {createPublicClient, http, type Address} from "viem";

const RPC = process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info";
const VAULT = (process.env.PREAUTH_VAULT_ADDRESS ??
  "0xd50a9e7B9f6e4cE334960b22dcAD80362DE57369") as Address;
const TUSD8 = (process.env.TUSD8_ADDRESS ??
  "0x456569838f1d43009A91ebA4263147Afd7233483") as Address;

/**
 * Walk up from the working directory to the workspace root.
 *
 * Neither `import.meta.dirname` nor `__dirname` is available here: the
 * workspace `tsconfig.json` emits CommonJS, which rules out the first, and the
 * file is ESM, which rules out the second. Finding the root by its marker also
 * means `pnpm verify` gives the same answer run from a subdirectory.
 */
function findRoot(): string {
  let at = resolve(process.cwd());
  for (;;) {
    if (existsSync(join(at, "pnpm-workspace.yaml")) && existsSync(join(at, "foundry.toml"))) return at;
    const up = dirname(at);
    if (up === at) {
      throw new Error("could not find the workspace root (no pnpm-workspace.yaml + foundry.toml above this directory)");
    }
    at = up;
  }
}

const ROOT = findRoot();

/** The numbers README.md and JUDGE.md put in front of a reader. */
const CLAIMED = {
  chainId: 44005,
  decimals: 6,
  runtimeBytes: 8_974,
  namedReverts: 22,
  externalFunctions: 20,
  events: 8,
  invariants: 14,
  maxHoldDurationDays: 30,
  mcpTools: 14,
  mandateBoundaries: 9,
  mandateReverts: 7,
} as const;

const vaultAbi = [
  {type: "function", name: "token", stateMutability: "view", inputs: [], outputs: [{type: "address"}]},
  {type: "function", name: "totalHeld", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "nextHoldId", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "maxHoldDuration", stateMutability: "pure", inputs: [], outputs: [{type: "uint64"}]},
  {
    type: "function",
    name: "solvency",
    stateMutability: "view",
    inputs: [],
    outputs: [{type: "uint256"}, {type: "uint256"}, {type: "bool"}],
  },
  {
    type: "function",
    name: "stats",
    stateMutability: "view",
    inputs: [],
    outputs: [
      {
        type: "tuple",
        components: [
          {name: "holdsOpened", type: "uint64"},
          {name: "holdsCaptured", type: "uint64"},
          {name: "holdsVoided", type: "uint64"},
          {name: "holdsReclaimed", type: "uint64"},
          {name: "totalAuthorized", type: "uint128"},
          {name: "totalCaptured", type: "uint128"},
          {name: "totalReturned", type: "uint128"},
          {name: "totalAgentCaptured", type: "uint128"},
        ],
      },
    ],
  },
] as const;

const erc20Abi = [
  {type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{type: "uint8"}]},
  {type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{type: "string"}]},
] as const;

type Outcome = "pass" | "fail" | "skip";
const results: {outcome: Outcome; what: string; detail: string}[] = [];

const pass = (what: string, detail: string) => results.push({outcome: "pass", what, detail});
const fail = (what: string, detail: string) => results.push({outcome: "fail", what, detail});
const skip = (what: string, detail: string) => results.push({outcome: "skip", what, detail});

/** Assert an observed value against a claimed one. */
function expect(what: string, got: unknown, want: unknown, note = ""): void {
  const suffix = note ? ` — ${note}` : "";
  if (got === want) pass(what, `${got}${suffix}`);
  else fail(what, `got ${got}, claimed ${want}${suffix}`);
}

/** Count regex matches across every file under `dir` whose name matches `only`. */
function countIn(dir: string, pattern: RegExp, only = /\.(sol|ts)$/): number {
  let total = 0;
  const walk = (at: string) => {
    for (const entry of readdirSync(at, {withFileTypes: true})) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (only.test(entry.name)) {
        total += (readFileSync(path, "utf8").match(pattern) ?? []).length;
      }
    }
  };
  walk(dir);
  return total;
}

function uniqueIn(dir: string, pattern: RegExp, only = /\.(sol|ts)$/): Set<string> {
  const found = new Set<string>();
  const walk = (at: string) => {
    for (const entry of readdirSync(at, {withFileTypes: true})) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (only.test(entry.name)) {
        for (const match of readFileSync(path, "utf8").matchAll(pattern)) found.add(match[1]);
      }
    }
  };
  walk(dir);
  return found;
}

async function main(): Promise<void> {
  console.log(`\nFiducia — verifying published claims\n  rpc:   ${RPC}\n  vault: ${VAULT}\n`);

  const client = createPublicClient({transport: http(RPC, {retryCount: 3, timeout: 20_000})});

  // ── the chain is the one we say it is ──────────────────────────────────
  expect("chain id", await client.getChainId(), CLAIMED.chainId);

  const [symbol, decimals] = await Promise.all([
    client.readContract({address: TUSD8, abi: erc20Abi, functionName: "symbol"}),
    client.readContract({address: TUSD8, abi: erc20Abi, functionName: "decimals"}),
  ]);
  expect("tUSD8 symbol", symbol, "tUSD8");
  expect("tUSD8 decimals", decimals, CLAIMED.decimals, "amounts are 6-decimal everywhere");

  // ── the deployed contract is the one in this tree ──────────────────────
  const code = await client.getCode({address: VAULT});
  if (!code || code === "0x") {
    fail("vault bytecode", `nothing deployed at ${VAULT}`);
  } else {
    expect("runtime bytecode size", (code.length - 2) / 2, CLAIMED.runtimeBytes, "bytes");
  }

  const vaultToken = await client.readContract({address: VAULT, abi: vaultAbi, functionName: "token"});
  (vaultToken as string).toLowerCase() === TUSD8.toLowerCase()
    ? pass("vault escrows tUSD8", vaultToken as string)
    : fail("vault escrows tUSD8", `vault holds ${vaultToken}, not ${TUSD8}`);

  const maxDuration = await client.readContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "maxHoldDuration",
  });
  expect("MAX_HOLD_DURATION", Number(maxDuration) / 86_400, CLAIMED.maxHoldDurationDays, "days");

  // ── the money adds up, in this block ───────────────────────────────────
  const [balance, owed, healthy] = (await client.readContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "solvency",
  })) as [bigint, bigint, boolean];

  healthy ? pass("solvency() healthy", "true") : fail("solvency() healthy", "false — the vault owes more than it holds");
  balance === owed
    ? pass("balance == owed", `${fmt(balance)} tUSD8, exactly`)
    : fail("balance == owed", `balance ${fmt(balance)} vs owed ${fmt(owed)}`);

  const stats = (await client.readContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "stats",
  })) as {
    holdsOpened: bigint;
    totalAuthorized: bigint;
    totalCaptured: bigint;
    totalReturned: bigint;
  };
  const held = await client.readContract({address: VAULT, abi: vaultAbi, functionName: "totalHeld"});
  const settled = stats.totalCaptured + stats.totalReturned + (held as bigint);
  stats.totalAuthorized === settled
    ? pass(
        "nothing created or lost",
        `authorized ${fmt(stats.totalAuthorized)} == captured ${fmt(stats.totalCaptured)} + returned ${fmt(stats.totalReturned)} + held ${fmt(held as bigint)}`,
      )
    : fail("nothing created or lost", `authorized ${fmt(stats.totalAuthorized)} vs ${fmt(settled)}`);

  const nextId = await client.readContract({address: VAULT, abi: vaultAbi, functionName: "nextHoldId"});
  pass("holds on this vault", `${Number(nextId) - 1} opened, readable by id from 1`);

  // ── the shape of the source matches what we advertise ──────────────────
  const errors = uniqueIn(join(ROOT, "contracts/src/interfaces"), /^\s*error ([A-Za-z0-9_]+)/gm);
  expect("named reverts", errors.size, CLAIMED.namedReverts, "one per distinct refusal");

  const invariants = uniqueIn(join(ROOT, "contracts/test"), /function (invariant_[A-Za-z0-9_]+)/g);
  expect("stateful invariants", invariants.size, CLAIMED.invariants);

  const mcpTools = uniqueIn(join(ROOT, "mcp/src"), /"(fiducia_[a-z_]+)"/g);
  expect("MCP tools", mcpTools.size, CLAIMED.mcpTools);

  // Every published error must appear in llms.txt, or the machine-readable
  // description is lying to the agent that reads it instead of the source.
  const llms = readFileSync(join(ROOT, "llms.txt"), "utf8");
  const undocumented = [...errors].filter((name) => !llms.includes(name));
  undocumented.length === 0
    ? pass("llms.txt documents every revert", `all ${errors.size}`)
    : fail("llms.txt documents every revert", `missing: ${undocumented.join(", ")}`);

  // ── the compiled ABI, when there is one ────────────────────────────────
  const artifact = join(ROOT, "contracts/out/PreAuthVault.sol/PreAuthVault.json");
  if (existsSync(artifact)) {
    const abi = JSON.parse(readFileSync(artifact, "utf8")).abi as {type: string; name?: string}[];
    const fns = abi.filter((x) => x.type === "function");
    const evs = abi.filter((x) => x.type === "event");
    const errs = abi.filter((x) => x.type === "error");
    expect("external functions", fns.length, CLAIMED.externalFunctions);
    expect("events", evs.length, CLAIMED.events);
    // Two of the ABI's errors are OpenZeppelin's, not ours; the published
    // count is deliberately the project's own.
    expect("ABI errors (ours + 2 inherited)", errs.length, CLAIMED.namedReverts + 2);
  } else {
    skip("ABI counts", "run `forge build` first, then `pnpm verify` checks these too");
  }

  // ── the prose cannot name a revert the contract does not have ──────────
  //
  // Worth a check of its own because the failure is silent and convincing:
  // `docs/ARCHITECTURE.md` carried a diagram promising `MandateCapExceeded`
  // and `MandateSpent` for weeks. Neither has ever existed. A reader checking
  // the documentation against the ABI finds the gap in a minute; a reader
  // trusting the documentation is simply misled.
  const prose = ["README.md", "JUDGE.md", "docs/ARCHITECTURE.md", "docs/SPEC-PREAUTH.md"]
    .map((name) => join(ROOT, name))
    .filter(existsSync)
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  const claimed = new Set([...prose.matchAll(/\brevert ([A-Z][A-Za-z0-9]+)/g)].map((m) => m[1]));
  // Errors reachable through the vault but owned by someone else.
  const inherited = new Set(["ReentrancyGuardReentrantCall", "SafeERC20FailedOperation"]);
  const scripted = uniqueIn(join(ROOT, "contracts/script"), /^\s*error ([A-Za-z0-9_]+)/gm);
  const phantom = [...claimed].filter(
    (name) => !errors.has(name) && !inherited.has(name) && !scripted.has(name),
  );
  phantom.length === 0
    ? pass("no invented reverts in the prose", `${claimed.size} named, all real`)
    : fail("no invented reverts in the prose", `not in the ABI: ${phantom.join(", ")}`);

  // ── the mandate guardrail run is committed, not described ──────────────
  const table = join(ROOT, "proof/mandate/table.txt");
  if (!existsSync(table)) {
    fail("committed guardrail run", "proof/mandate/table.txt is missing");
  } else {
    const text = readFileSync(table, "utf8");
    const reverted = (text.match(/outcome +REVERTED/g) ?? []).length;
    const captured = (text.match(/outcome +CAPTURED/g) ?? []).length;
    const txs = new Set(text.match(/\/tx\/0x[0-9a-f]{64}/g) ?? []);
    expect("mandate boundaries on chain", reverted + captured, CLAIMED.mandateBoundaries);
    expect("…of which really reverted", reverted, CLAIMED.mandateReverts, `${txs.size} tx hashes to open`);

    // "Reverted with exactly the advertised <Error>" is the whole point: a row
    // that reverts for some other reason is a pass by accident, so the run
    // records which error it got and this refuses to count the generic ones.
    const named = (text.match(/reverted with exactly the advertised [A-Z][A-Za-z]+/g) ?? []).length;
    named === reverted
      ? pass("each refusal named its rule", `${named} of ${reverted}`)
      : fail("each refusal named its rule", `only ${named} of ${reverted} reverts matched their advertised error`);
  }

  report();
}

function fmt(units: bigint): string {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
  return `${whole.toLocaleString("en-US")}.${frac}`;
}

function report(): void {
  const width = Math.max(...results.map((r) => r.what.length));
  for (const {outcome, what, detail} of results) {
    const mark = outcome === "pass" ? "✓" : outcome === "fail" ? "✗" : "–";
    const line = `  ${mark} ${what.padEnd(width)}  ${detail}`;
    outcome === "fail" ? console.error(line) : console.log(line);
  }

  const failed = results.filter((r) => r.outcome === "fail").length;
  const skipped = results.filter((r) => r.outcome === "skip").length;
  const passed = results.length - failed - skipped;

  if (failed > 0) {
    console.error(
      `\n${failed} claim${failed === 1 ? "" : "s"} no longer hold${failed === 1 ? "s" : ""}. ` +
        `Fix the number, not the check.\n`,
    );
    process.exit(1);
  }
  console.log(`\n${passed} claims verified${skipped ? `, ${skipped} skipped` : ""}.\n`);
}

main().catch((error) => {
  console.error(`\nVerification could not complete: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

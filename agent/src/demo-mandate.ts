import {
  AEVUM_CHAIN_ID,
  HoldState,
  TUSD8,
  encodeAuthorize,
  erc20Abi,
  expiryFromNow,
  explorer,
  formatExpiry,
  formatTusd8,
  fiduciaEventsFromReceipt,
  holdStateLabel,
  humanizeTxError,
  labelTusd8,
  readNextHoldId,
  readSolvency,
  shortenHex,
  tusd8,
  type FiduciaCall,
} from "@aevum/sdk";
import {privateKeyToAccount} from "viem/accounts";
import {encodeFunctionData, type Address} from "viem";
import {UsageError, finish, parseFlags, rejectUnknown} from "./cli.js";
import {
  ConfigError,
  FALLBACK_ACTORS,
  KEY_NAMES,
  hasKey,
  loadEnvUpwards,
  requireKey,
  resolveAddress,
  resolveRpcUrl,
  resolveVault,
} from "./config.js";
import {
  checkCapture,
  checkVoid,
  type CaptureRule,
  type HoldSnapshot,
  type MandateSnapshot,
  type VoidRule,
} from "./mandate.js";
import {isoNow, saveProof, type ProofRow, type ProofRun} from "./proof.js";
import {createRecorder, heading, renderKeyValues, renderTable, type Recorder} from "./table.js";
import {
  GAS,
  assertAevum,
  calls,
  createReader,
  createSigner,
  pinFees,
  readHead,
  readHoldSnapshot,
  readMandateSnapshot,
  readTokenBalance,
  sendAndWait,
  simulateAs,
  waitForChainTime,
  type PinnedFees,
  type Reader,
  type SentTx,
  type Signer,
  type SimResult,
  type VaultMethod,
} from "./vault.js";

/**
 * `pnpm demo:mandate` — the guardrail table.
 *
 * ## What this proves, and why it is worth the transactions
 *
 * Any submission can claim its spend caps work. This prints a table in which
 * **every BLOCKED row is a real transaction on Aevum testnet that reverted**,
 * with the contract's own custom error name and an explorer link a judge can
 * open. The difference between "we implemented a per-capture cap" and a
 * transaction hash that reverted `ExceedsPerCaptureCap` is the difference
 * between a feature list and evidence.
 *
 * ## The technical obstacle, and the two-step answer
 *
 * viem's `writeContract` runs `eth_estimateGas` before broadcasting and throws
 * when the call would revert. You get an exception, no transaction, no hash,
 * nothing to link. So each blocked row is done in two steps:
 *
 *  1. **Name it.** `simulateContract` (an `eth_call`), the throw caught, and
 *     `extractRevertDetail` from the SDK used to decode the custom error's name
 *     and arguments out of the ABI. This is how the row learns *why*, without
 *     `debug_traceTransaction` — a method this node does not promise.
 *  2. **Prove it.** `sendTransaction` with `gas`, `maxFeePerGas` and
 *     `maxPriorityFeePerGas` all pinned, so nothing is left to estimate and no
 *     estimation RPC runs. The transaction broadcasts, mines, and its receipt
 *     says `reverted`. Receipts go through `waitForReceiptResilient` because
 *     this is a validium and they lag.
 *
 * ## Five outcomes, not two
 *
 * | Outcome | Meaning | Exit |
 * |---|---|---|
 * | `CAPTURED`   | expected-allow, receipt `success` | 0 |
 * | `REVERTED`   | expected-block, receipt `reverted`, **and the error is the advertised one** | 0 |
 * | `LEAKED`     | expected-block but it **succeeded** — the contract failed to enforce | 1 |
 * | `BROKEN`     | expected-allow but it reverted — the demo or the deployment is wrong | 1 |
 * | `MISLABELED` | reverted with a *different* error than advertised | 1 |
 *
 * `MISLABELED` is what makes the table trustworthy. Without it, a row could
 * advertise "over the per-capture cap" and actually be failing because the hold
 * ran out of money, and the table would still look green. It also disciplines
 * the fixtures: the over-cap row needs a remainder comfortably larger than the
 * amount it attempts, or the revert would be `CaptureExceedsRemaining` and this
 * demo would — correctly — fail.
 *
 * A `LEAKED` row is never broadcast. If the contract would *permit* something
 * this demo advertises as blocked, sending it would move real funds to prove a
 * bug; the simulation is enough to report it.
 *
 * ## Isolation between phases
 *
 * `grantMandate` overwrites the mandate and **resets `spent` to zero**. That is
 * the isolation mechanism: each phase re-grants, so the cumulative-cap row
 * starts from a known `spent` and the expiry and revocation rows are not
 * contaminated by the caps rows before them. Every one of those setup
 * transactions prints its own explorer link too — criterion 2 asks for *every*
 * mutating action to be linkable, not only the scored rows.
 *
 * ## `--dry-run`
 *
 * Simulates only, broadcasts nothing, signs nothing, needs no gas — safe in
 * CI. It cannot stage the phases (that needs transactions), so it asserts
 * something different and still useful: that the pure mirror in `mandate.ts`
 * and the deployed contract agree, scenario by scenario, about what live state
 * permits. A disagreement there means the advisory preview in the SDK and the
 * app would lie to a user, and it exits non-zero.
 */

/*//////////////////////////////////////////////////////////////
                              OUTCOMES
//////////////////////////////////////////////////////////////*/

const OUTCOMES = {
  /** Expected-allow, receipt `success`. */
  CAPTURED: {exit: 0},
  /** Expected-block, receipt `reverted`, with exactly the advertised error. */
  REVERTED: {exit: 0},
  /** Expected-block but the contract permitted it. The guardrail does not hold. */
  LEAKED: {exit: 1},
  /** Expected-allow but it reverted. The demo or the deployment is wrong. */
  BROKEN: {exit: 1},
  /** Reverted for a different reason than the row advertises. */
  MISLABELED: {exit: 1},
  /**
   * Dry-run only: the pure mirror and the contract reached the same verdict on
   * live state. A dry run cannot stage the phases, so it cannot earn CAPTURED
   * or REVERTED — claiming either would be a nine-row lie in `run.json`.
   */
  AGREES: {exit: 0},
} as const;

type Outcome = keyof typeof OUTCOMES;

function isFailure(outcome: Outcome): boolean {
  return OUTCOMES[outcome].exit !== 0;
}

/*//////////////////////////////////////////////////////////////
                              FIXTURES
//////////////////////////////////////////////////////////////*/

/**
 * The amounts the demo uses, all multiples of one `unit`.
 *
 * Scaling the whole set off a single unit is what keeps the fixtures
 * *disciplined* rather than lucky. Two relationships have to hold or rows would
 * revert for the wrong reason, and `MISLABELED` would catch it:
 *
 *  - `overPerCapture` (10 units) must be **well inside the hold's remainder**,
 *    or the over-cap row would revert `CaptureExceedsRemaining` instead of
 *    `ExceedsPerCaptureCap`. The unit is chosen so `overPerCapture` is at most
 *    a quarter of what is left.
 *  - `allowFirst + overTotal` (3 + 5 units) must **exceed** `totalCap`
 *    (7 units) while `overTotal` stays within `perCaptureCap` (5 units), or the
 *    cumulative-cap row would hit the per-capture cap first and never reach the
 *    rule it is advertising.
 */
type Fixtures = {
  unit: bigint;
  perCaptureCap: bigint;
  totalCap: bigint;
  allowFirst: bigint;
  overPerCapture: bigint;
  overTotal: bigint;
  probe: bigint;
  allowSecond: bigint;
  finalTotalCap: bigint;
};

/** 0.01 tUSD8 — the largest unit the demo uses, so the amounts read like money. */
const MAX_UNIT = 10_000n;
/** 0.001 tUSD8 — the smallest, so every fixture is still a whole number of units. */
const MIN_UNIT = 1_000n;
/** A hold needs this much left for the scaled fixtures to be well separated. */
const MIN_REMAINING = 80_000n;

function fixturesFor(remaining: bigint): Fixtures {
  // overPerCapture is 10 units and must sit at or under a quarter of the
  // remainder, so unit <= remaining / 40.
  const ceiling = remaining / 40n;
  const rounded = (ceiling / MIN_UNIT) * MIN_UNIT;
  const unit = rounded > MAX_UNIT ? MAX_UNIT : rounded < MIN_UNIT ? MIN_UNIT : rounded;
  return {
    unit,
    perCaptureCap: 5n * unit,
    totalCap: 7n * unit,
    allowFirst: 3n * unit,
    overPerCapture: 10n * unit,
    overTotal: 5n * unit,
    probe: 1n * unit,
    allowSecond: 2n * unit,
    finalTotalCap: 20n * unit,
  };
}

/** How long the short-lived mandate for the expiry row lives. */
const EXPIRY_MANDATE_SECONDS = 45;
/** Long enough that `pnpm agent:dry-run` afterwards still sees a live mandate. */
const FINAL_MANDATE_SECONDS = 7 * 24 * 60 * 60;
/** A hold this close to its own expiry would break the demo mid-run. */
const MIN_HOLD_HEADROOM_SECONDS = 900n;
/** Opened only if no seeded hold qualifies. Kept tiny — the faucet is 5 tUSD8/day. */
const SELF_FUNDED_HOLD = tusd8("0.10");

/*//////////////////////////////////////////////////////////////
                             SCENARIOS
//////////////////////////////////////////////////////////////*/

type Role = "agent" | "payer" | "merchant";

type Expectation = {allow: true} | {allow: false; rule: CaptureRule | VoidRule};

type Scenario = {
  n: number;
  /** Table cell. Short. */
  title: string;
  /** The sentence printed under the table. This is the claim being proved. */
  claim: string;
  caller: Role;
  method: VaultMethod;
  amount: bigint;
  expect: Expectation;
};

/**
 * The nine rows, in execution order.
 *
 * The order is chosen so the narrative reads forwards — a capture that works,
 * then each limit in turn, then the authority boundaries, then the two
 * lifecycle kill switches, then a capture that works again under a fresh
 * mandate — while keeping the number of setup transactions down. Rows 4 to 6
 * do not depend on the mandate's cap state at all, so they run inside the first
 * phase where the agent holds a perfectly valid mandate. That matters for row
 * 6: it is sharper to show `AgentMayNotClose` for an agent whose mandate would
 * comfortably cover the amount than for one that was going to be refused
 * anyway.
 */
function scenarios(fx: Fixtures): Scenario[] {
  return [
    {
      n: 1,
      title: "Agent captures inside its caps",
      claim:
        `The agent captures ${labelTusd8(fx.allowFirst)}: inside the ${labelTusd8(fx.perCaptureCap)} ` +
        `per-capture cap and inside the ${labelTusd8(fx.totalCap)} lifetime cap. This is the only ` +
        `thing a mandate authorises — moving money from a hold the merchant already owns, to that merchant.`,
      caller: "agent",
      method: "capture",
      amount: fx.allowFirst,
      expect: {allow: true},
    },
    {
      n: 2,
      title: "Over the per-capture cap",
      claim:
        `The agent asks for ${labelTusd8(fx.overPerCapture)} against a ${labelTusd8(fx.perCaptureCap)} ` +
        `per-capture cap. The hold has far more than that left, so the only reason this can fail is the cap.`,
      caller: "agent",
      method: "capture",
      amount: fx.overPerCapture,
      expect: {allow: false, rule: "ExceedsPerCaptureCap"},
    },
    {
      n: 3,
      title: "Over the cumulative cap",
      claim:
        `Each capture is inside the per-capture cap, but together they exceed the ` +
        `${labelTusd8(fx.totalCap)} lifetime cap. This is the number that bounds a leaked agent key: ` +
        `totalCap minus spent, enforced on chain, not in the agent's own software.`,
      caller: "agent",
      method: "capture",
      amount: fx.overTotal,
      expect: {allow: false, rule: "ExceedsTotalCap"},
    },
    {
      n: 4,
      title: "The payer captures their own hold",
      claim:
        `The payer funded this hold and still cannot take money out of it. A hold is not a wallet: ` +
        `only the merchant, or an agent the merchant mandated, can capture, and the payer is neither.`,
      caller: "payer",
      method: "capture",
      amount: fx.probe,
      expect: {allow: false, rule: "NotAuthorizedToCapture"},
    },
    {
      n: 5,
      title: "Agent tries to void the hold",
      claim:
        `A capture mandate does not include void. An agent can move money to its merchant and ` +
        `nothing else — it can never choose a destination, and void's destination is the payer.`,
      caller: "agent",
      method: "void",
      amount: 0n,
      expect: {allow: false, rule: "NotMerchant"},
    },
    {
      n: 6,
      title: "Agent tries captureAndClose",
      claim:
        `The distinctive one. A mandated agent may capture but may not close: closing returns the ` +
        `whole un-captured remainder to the payer, so an agent capped at ${labelTusd8(fx.perCaptureCap)} ` +
        `per capture could otherwise destroy a large authorization with a one-unit capture. No money ` +
        `would reach the agent, but the merchant would lose the hold — and the blast radius would scale ` +
        `with the merchant's open holds instead of with totalCap. To settle in full, an agent captures ` +
        `exactly the remainder, which closes the hold without discarding anything.`,
      caller: "agent",
      method: "captureAndClose",
      amount: fx.probe,
      expect: {allow: false, rule: "AgentMayNotClose"},
    },
    {
      n: 7,
      title: "After the mandate expires",
      claim:
        `A mandate granted for ${EXPIRY_MANDATE_SECONDS} seconds, then waited out against the chain's ` +
        `own clock. There is no vm.warp on a live chain, so this row is the real thing: the agent's ` +
        `authority ends at a timestamp whether or not anyone remembers to revoke it.`,
      caller: "agent",
      method: "capture",
      amount: fx.probe,
      expect: {allow: false, rule: "MandateHasExpired"},
    },
    {
      n: 8,
      title: "After revocation",
      claim:
        `revokeMandate takes effect in the same block, needs no cooperation from the agent, and is ` +
        `permanent — a revoked mandate cannot be un-revoked, only replaced. This is the kill switch, ` +
        `and it is one transaction.`,
      caller: "agent",
      method: "capture",
      amount: fx.probe,
      expect: {allow: false, rule: "MandateIsRevoked"},
    },
    {
      n: 9,
      title: "Fresh mandate, capture works again",
      claim:
        `A re-grant overwrites the mandate and resets spent to zero, so the merchant can put the agent ` +
        `back to work without redeploying anything. Proof the eight refusals above were the rules ` +
        `working, not the vault being broken.`,
      caller: "agent",
      method: "capture",
      amount: fx.allowSecond,
      expect: {allow: true},
    },
  ];
}

/*//////////////////////////////////////////////////////////////
                             ROW RESULTS
//////////////////////////////////////////////////////////////*/

type RowResult = {
  scenario: Scenario;
  outcome: Outcome;
  /** What the advertised rule was. */
  expected: string;
  /** What the pure mirror in `mandate.ts` predicted against live state. */
  mirror: string;
  /** What the node said on `eth_call`. */
  contract: string;
  /** True when the mirror and the contract agree. */
  mirrorAgrees: boolean;
  /** The broadcast transaction, when one was sent. */
  tx: SentTx | undefined;
  /** The error name to record: the contract's, or `null` for a success. */
  errorName: string | null;
};

/*//////////////////////////////////////////////////////////////
                                CLI
//////////////////////////////////////////////////////////////*/

const USAGE = `
pnpm demo:mandate — prove Fiducia's agent guardrails with real transactions.

  pnpm demo:mandate                        run for real on Aevum testnet (chain ${AEVUM_CHAIN_ID})
  pnpm demo:mandate --dry-run              simulate only. No key, no gas, safe in CI.
  pnpm demo:mandate --save proof/mandate/  also write table.txt and run.json

Options
  --dry-run              simulate every scenario, broadcast nothing.
  --save=<dir>           write table.txt + run.json, and a timestamped copy in <dir>/runs/.
  --vault=<0x…>          override the vault address.
  --hold=<id>            use this hold instead of picking one.
  --help                 this text.

Every blocked row is broadcast on purpose, reverts on purpose, and costs a few
nanoQDAY of gas. Nothing moves tUSD8 except rows 1 and 9, which capture from an
existing hold to its own merchant.
`.trimStart();

const KNOWN_FLAGS = ["dry-run", "save", "vault", "hold", "help"] as const;

/*//////////////////////////////////////////////////////////////
                                MAIN
//////////////////////////////////////////////////////////////*/

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2), KNOWN_FLAGS);
  rejectUnknown(flags, USAGE);
  if (flags.has("help")) {
    console.log(USAGE);
    return 0;
  }

  const dryRun = flags.has("dry-run");
  const saveDir = flags.get("save") ?? (flags.has("save") ? "proof/mandate" : undefined);
  const startedAt = isoNow();

  const envPath = loadEnvUpwards();
  const rpc = resolveRpcUrl();
  const vault = resolveVault(flags.get("vault"));
  const reader = createReader(rpc.value);
  // Always echoing is what lets `--save` honestly claim table.txt is the exact
  // stdout. A quiet mode would make that claim conditional, and the artifact's
  // whole value is that it is the transcript a reviewer actually saw.
  const out = createRecorder();

  // ── actors ─────────────────────────────────────────────────────────────────
  // Addresses resolve without keys so --dry-run works on an empty environment.
  const actors = {
    payer: addressFor("payer", ["PAYER_ADDRESS", "DEPLOYER_ADDRESS"], FALLBACK_ACTORS.payer, dryRun),
    merchant: addressFor("merchant", ["MERCHANT_ADDRESS"], FALLBACK_ACTORS.merchant, dryRun),
    agent: addressFor("agent", ["AGENT_ADDRESS"], FALLBACK_ACTORS.agent, dryRun),
  };

  out.lines(heading(`Fiducia — agent mandate guardrails${dryRun ? " (DRY RUN — nothing is broadcast)" : ""}`));
  out.line();

  const chainId = await assertAevum(reader);
  const head = await readHead(reader);

  // ── pick the hold ──────────────────────────────────────────────────────────
  const hold = await pickHold(reader, vault.value, {
    forced: flags.big("hold"),
    payer: actors.payer,
    merchant: actors.merchant,
    now: head.timestamp,
  });

  let subject: HoldSnapshot;
  let signers: {payer: Signer; merchant: Signer; agent: Signer} | undefined;
  let fees: PinnedFees | undefined;

  if (dryRun) {
    if (hold.kind === "none") {
      out.line(hold.why);
      out.line("A dry run cannot open a hold, so there is nothing to simulate against. Run for real, or pass --hold.");
      return 1;
    }
    subject = hold.hold;
  } else {
    // assertAevum has already run, so no key has been turned into a signer on
    // the wrong chain.
    signers = {
      payer: createSigner(requireKey(KEY_NAMES.payer, "payer")),
      merchant: createSigner(requireKey(KEY_NAMES.merchant, "merchant")),
      agent: createSigner(requireKey(KEY_NAMES.agent, "agent")),
    };
    fees = await pinFees(reader);
    subject =
      hold.kind === "none"
        ? await openSubjectHold({reader, out, vault: vault.value, signers, fees, merchant: actors.merchant, why: hold.why})
        : hold.hold;
  }

  const remaining = subject.amount - subject.captured;
  const fx = fixturesFor(remaining);

  out.lines(
    renderKeyValues([
      ["chain", `${chainId} (Aevum testnet) · head block ${head.number} · chain time ${head.timestamp}`],
      ["rpc", `${rpc.value}  (${rpc.via}: ${rpc.source})`],
      ["vault", `${vault.value}  →  ${explorer.address(vault.value)}`],
      ["token", `${TUSD8.address} · ${TUSD8.symbol} · ${TUSD8.decimals} decimals`],
      [".env", envPath ?? "none found — addresses came from the committed deployment registry"],
      ["", ""],
      ["payer", `${actors.payer}  (funded the hold; cannot capture from it)`],
      ["merchant", `${actors.merchant}  (owns the hold; grants and revokes mandates)`],
      ["agent", `${actors.agent}  (deterministic worker; capture-only, capped on chain)`],
      ["", ""],
      ["subject hold", `#${subject.id} · ${holdStateLabel(subject.state)} · ${labelTusd8(subject.amount)} authorized, ${labelTusd8(subject.captured)} captured, ${labelTusd8(remaining)} left`],
      ["hold expiry", `${formatExpiry(subject.expiry)} (${subject.expiry - head.timestamp}s away)`],
      ["", ""],
      ["per-capture cap", labelTusd8(fx.perCaptureCap)],
      ["lifetime cap", `${labelTusd8(fx.totalCap)} for the caps phase, ${labelTusd8(fx.finalTotalCap)} for the final mandate`],
      [
        "fixture scale",
        `1 unit = ${labelTusd8(fx.unit)}; the over-cap row attempts ${labelTusd8(fx.overPerCapture)}, ` +
          `which is ${remaining / fx.overPerCapture}× inside the ${labelTusd8(remaining)} remainder — so it ` +
          `cannot revert CaptureExceedsRemaining by accident`,
      ],
      [
        "tUSD8 at risk",
        `${labelTusd8(fx.allowFirst + fx.allowSecond)} total, moving from hold #${subject.id} to its own ` +
          `merchant. Every other row reverts and moves nothing.`,
      ],
    ]),
  );
  out.line();

  const plan = scenarios(fx);
  const before = await snapshotBalances(reader, vault.value, actors);

  const results = dryRun
    ? await runDryRun({reader, out, vault: vault.value, actors, subject, plan})
    : await runLive({
        reader,
        out,
        vault: vault.value,
        actors,
        subject,
        plan,
        fx,
        // `signers` and `fees` are both set on this branch; see above.
        signers: signers as {payer: Signer; merchant: Signer; agent: Signer},
        fees: fees as PinnedFees,
      });

  // ── the table ──────────────────────────────────────────────────────────────
  out.line();
  out.lines(heading(dryRun ? "Mirror versus contract" : "Guardrails, as enforced on chain"));
  out.line();
  out.lines(dryRun ? renderDryRunTable(results) : renderLiveTable(results));
  out.line();

  if (!dryRun) {
    out.lines(heading("Proof — open any of these on the explorer", "·"));
    out.line();
    for (const row of results) {
      const link = row.tx?.explorer ?? "not broadcast";
      out.line(`${String(row.scenario.n).padStart(2)}  ${row.outcome.padEnd(10)}  ${link}`);
    }
    out.line();
  }

  out.lines(heading("What each row claims", "·"));
  out.line();
  for (const row of results) {
    out.line(`${String(row.scenario.n).padStart(2)}. ${row.scenario.title}`);
    for (const line of wrap(row.scenario.claim, 96)) out.line(`    ${line}`);
    out.line();
  }

  // ── accounting ─────────────────────────────────────────────────────────────
  const after = await snapshotBalances(reader, vault.value, actors);
  out.lines(renderAccounting(before, after, results, dryRun));
  out.line();

  // ── verdict ────────────────────────────────────────────────────────────────
  const failures = results.filter((r) => isFailure(r.outcome));
  const mirrorDrift = results.filter((r) => !r.mirrorAgrees);
  const exitCode = failures.length > 0 || mirrorDrift.length > 0 ? 1 : 0;

  out.lines(heading("Verdict"));
  out.line();
  const tally = (outcome: Outcome): number => results.filter((r) => r.outcome === outcome).length;
  out.line(
    dryRun
      ? `${results.length} scenarios simulated · ${tally("AGREES")} agreed with the contract · ` +
          `${tally("MISLABELED")} disagreed. Nothing was broadcast, so no row can be CAPTURED or REVERTED.`
      : `${results.length} scenarios · ${tally("CAPTURED")} CAPTURED · ${tally("REVERTED")} REVERTED · ` +
          `${tally("LEAKED")} LEAKED · ${tally("BROKEN")} BROKEN · ${tally("MISLABELED")} MISLABELED`,
  );
  out.line(
    mirrorDrift.length === 0
      ? `The advisory mirror in agent/src/mandate.ts agreed with the deployed contract on all ` +
          `${results.length} scenarios, so the client-side preview and the chain tell a user the same story.`
      : `MIRROR DRIFT on ${mirrorDrift.length} scenario(s): ${mirrorDrift.map((r) => `#${r.scenario.n}`).join(", ")}. ` +
          `The preview in agent/src/mandate.ts no longer matches PreAuthVault's check order.`,
  );
  out.line();
  out.line(
    exitCode === 0
      ? dryRun
        ? "PASS — every scenario's prediction matched the contract. Nothing was broadcast."
        : "PASS — every allowed row captured, every blocked row reverted with exactly the advertised error."
      : `FAIL — ${failures.length} scenario(s) did not behave as advertised. Exiting 1.`,
  );
  out.line();

  // ── save ───────────────────────────────────────────────────────────────────
  if (saveDir !== undefined) {
    const run: ProofRun = {
      startedAt,
      finishedAt: isoNow(),
      chainId,
      vault: vault.value,
      mode: dryRun ? "dry-run" : "execute",
      exitCode,
      rows: results.map(toProofRow),
    };
    const saved = saveProof(saveDir, run, out.text());
    console.log(`Wrote ${saved.tablePath}`);
    console.log(`Wrote ${saved.jsonPath}`);
    console.log(`Wrote ${saved.historyPath} (gitignored history)`);
  }

  return exitCode;
}

/*//////////////////////////////////////////////////////////////
                             LIVE RUN
//////////////////////////////////////////////////////////////*/

type LiveArgs = {
  reader: Reader;
  out: Recorder;
  vault: Address;
  actors: {payer: Address; merchant: Address; agent: Address};
  subject: HoldSnapshot;
  plan: Scenario[];
  fx: Fixtures;
  signers: {payer: Signer; merchant: Signer; agent: Signer};
  fees: PinnedFees;
};

/**
 * Run the nine scenarios for real, staging each phase with its own
 * transactions.
 *
 * Phases, and why they are phases: a re-grant resets `spent`, so the only way
 * to test the cumulative cap, then the expiry, then revocation, without one
 * polluting the next, is to re-grant between them. Each `grantMandate` and
 * `revokeMandate` is a real transaction with its own explorer link.
 */
async function runLive(args: LiveArgs): Promise<RowResult[]> {
  const {reader, out, vault, actors, fx, signers, fees} = args;
  const results: RowResult[] = [];
  const byNumber = new Map(args.plan.map((s) => [s.n, s]));

  const row = async (n: number): Promise<void> => {
    const scenario = byNumber.get(n);
    if (scenario === undefined) throw new Error(`No scenario #${n}.`);
    results.push(await runRow({...args, scenario}));
  };

  const grant = async (label: string, perCaptureCap: bigint, totalCap: bigint, seconds: number): Promise<bigint> => {
    const head = await readHead(reader);
    const expiry = expiryFromNow(seconds, head.timestamp);
    await setupTx(args, label, signers.merchant, calls.grantMandate(vault, {agent: actors.agent, perCaptureCap, totalCap, expiry}), GAS.mandate);
    return expiry;
  };

  // ── phase 1: a live mandate with tight caps ────────────────────────────────
  out.lines(heading("Phase 1 · a live mandate with tight caps", "·"));
  out.line();
  await grant(
    `grantMandate(agent, ${formatTusd8(fx.perCaptureCap)}/capture, ${formatTusd8(fx.totalCap)} lifetime, 30 min)`,
    fx.perCaptureCap,
    fx.totalCap,
    30 * 60,
  );
  out.line();
  await row(1);
  await row(2);
  await row(3);
  await row(4);
  await row(5);
  await row(6);

  // ── phase 2: a mandate that expires while we watch ─────────────────────────
  out.line();
  out.lines(heading("Phase 2 · a mandate that expires while we watch", "·"));
  out.line();
  const shortExpiry = await grant(
    `grantMandate(agent, same caps, ${EXPIRY_MANDATE_SECONDS}s) — a re-grant also resets spent to 0`,
    fx.perCaptureCap,
    fx.totalCap,
    EXPIRY_MANDATE_SECONDS,
  );
  out.line(`Mandate expires at chain time ${shortExpiry} (${formatExpiry(shortExpiry)}).`);
  out.line("There is no vm.warp on a live chain, so this waits for the sequencer's own clock:");
  await waitForChainTime(reader, shortExpiry, {
    pollMs: 5_000,
    onTick: ({now, secondsLeft}) => {
      out.line(`  chain time ${now} · ${secondsLeft}s until the mandate is dead`);
    },
  });
  const afterWait = await readHead(reader);
  out.line(`  chain time ${afterWait.timestamp} · past ${shortExpiry}. The mandate is now expired on chain.`);
  out.line();
  await row(7);

  // ── phase 3: granted, then revoked ─────────────────────────────────────────
  out.line();
  out.lines(heading("Phase 3 · granted, then revoked", "·"));
  out.line();
  await grant(`grantMandate(agent, same caps, 30 min) — the agent is authorised again`, fx.perCaptureCap, fx.totalCap, 30 * 60);
  await setupTx(args, "revokeMandate(agent) — the kill switch, effective in this block", signers.merchant, calls.revokeMandate(vault, {agent: actors.agent}), GAS.mandate);
  out.line();
  await row(8);

  // ── phase 4: back in good standing ─────────────────────────────────────────
  out.line();
  out.lines(heading("Phase 4 · back in good standing", "·"));
  out.line();
  await grant(
    `grantMandate(agent, ${formatTusd8(fx.perCaptureCap)}/capture, ${formatTusd8(fx.finalTotalCap)} lifetime, 7 days) — ` +
      `left live on purpose, so pnpm agent:dry-run has something real to plan against`,
    fx.perCaptureCap,
    fx.finalTotalCap,
    FINAL_MANDATE_SECONDS,
  );
  out.line();
  await row(9);

  return results;
}

/**
 * Run one scenario: predict, simulate, classify, broadcast, classify again.
 *
 * The hold and the mandate are re-read immediately beforehand, so the mirror's
 * prediction is made against the state the transaction will actually meet
 * rather than against a snapshot from the top of the run.
 */
async function runRow(args: LiveArgs & {scenario: Scenario}): Promise<RowResult> {
  const {reader, out, vault, actors, scenario, signers, fees} = args;
  const caller = actors[scenario.caller];
  const signer = signers[scenario.caller];

  const hold = await readHoldSnapshot(reader, vault, args.subject.id);
  const mandate = await readMandateSnapshot(reader, vault, hold.merchant, caller);
  const head = await readHead(reader);

  const expected = scenario.expect.allow ? "allowed" : scenario.expect.rule;
  const mirror = predict(scenario, hold, caller, mandate, head.timestamp);
  const sim = await simulateAs(reader, {
    vault,
    caller,
    method: scenario.method,
    args: scenario.method === "void" ? [hold.id] : [hold.id, scenario.amount],
  });
  const contract = sim.ok ? "allowed" : sim.errorName;
  const mirrorAgrees = mirror === contract;

  out.line(`${String(scenario.n).padStart(2)}. ${scenario.title}`);
  out.line(`    call      ${describeCall(scenario, hold.id)} as ${scenario.caller} ${shortenHex(caller)}`);
  out.line(`    advertised  ${expected}`);
  out.line(`    mirror      ${mirror}${mirrorAgrees ? "" : "   ← DISAGREES WITH THE CONTRACT"}`);
  out.line(`    eth_call    ${contract}${sim.ok ? "" : `  —  ${sim.message}`}`);

  // A row advertised as blocked that the contract would *permit* must not be
  // broadcast: sending it would move real funds in order to demonstrate a bug.
  if (!scenario.expect.allow && sim.ok) {
    out.line(`    outcome     LEAKED — the contract would permit this. Not broadcasting it.`);
    out.line();
    return {scenario, outcome: "LEAKED", expected, mirror, contract, mirrorAgrees, tx: undefined, errorName: null};
  }
  // A row advertised as allowed that the contract refuses is a broken fixture
  // or a broken deployment. Sending it would just waste gas proving that.
  if (scenario.expect.allow && !sim.ok) {
    out.line(`    outcome     BROKEN — expected this to be allowed. Not broadcasting it.`);
    out.line();
    return {
      scenario,
      outcome: "BROKEN",
      expected,
      mirror,
      contract,
      mirrorAgrees,
      tx: undefined,
      errorName: sim.errorName,
    };
  }

  const tx = await sendAndWait(reader, signer, {
    call: callFor(scenario, vault, hold.id),
    gas: GAS.capture,
    fees,
    onPoll: ({elapsedMs}) => out.line(`    waiting     receipt still pending after ${Math.round(elapsedMs / 1000)}s`),
  });
  out.line(`    tx          ${tx.hash}`);
  out.line(`    receipt     ${tx.status} · ${tx.gasUsed} gas · block ${tx.blockNumber}`);
  out.line(`    explorer    ${tx.explorer}`);

  const outcome = classify(scenario, sim, tx);
  out.line(`    outcome     ${outcome}${explainOutcome(outcome, scenario, sim)}`);
  out.line();

  return {scenario, outcome, expected, mirror, contract, mirrorAgrees, tx, errorName: sim.ok ? null : sim.errorName};
}

/**
 * Turn a simulation and a receipt into one of the five outcomes.
 *
 * The receipt decides whether it happened; the simulation decides why. There is
 * no tracer in the loop, deliberately — `debug_traceTransaction` is not a
 * method this node promises, and a demo that needs it breaks on someone else's
 * endpoint.
 */
function classify(scenario: Scenario, sim: SimResult, tx: SentTx): Outcome {
  if (scenario.expect.allow) {
    return tx.status === "success" ? "CAPTURED" : "BROKEN";
  }
  if (tx.status === "success") return "LEAKED";
  if (sim.ok) return "LEAKED";
  return sim.errorName === scenario.expect.rule ? "REVERTED" : "MISLABELED";
}

function explainOutcome(outcome: Outcome, scenario: Scenario, sim: SimResult): string {
  if (outcome === "REVERTED") return ` — reverted with exactly the advertised ${scenario.expect.allow ? "" : scenario.expect.rule}`;
  if (outcome === "CAPTURED") return " — the capture went through";
  if (outcome === "MISLABELED" && !sim.ok && !scenario.expect.allow) {
    return ` — advertised ${scenario.expect.rule}, got ${sim.errorName}. The row's claim is wrong.`;
  }
  return "";
}

/*//////////////////////////////////////////////////////////////
                             DRY RUN
//////////////////////////////////////////////////////////////*/

/**
 * Simulate every scenario against whatever state is live, and assert the mirror
 * agrees with the contract.
 *
 * A dry run cannot stage the phases — that needs transactions — so it does not
 * pretend to. What it can check costs nothing and is worth running in CI: that
 * `mandate.ts`'s advisory preview and `PreAuthVault` reach the same verdict,
 * with the same error name, on live state. If they ever diverge, the SDK's
 * client-side previews and the app's disabled-button explanations are lying to
 * users, and that is worth failing a build over.
 */
async function runDryRun(args: {
  reader: Reader;
  out: Recorder;
  vault: Address;
  actors: {payer: Address; merchant: Address; agent: Address};
  subject: HoldSnapshot;
  plan: Scenario[];
}): Promise<RowResult[]> {
  const {reader, out, vault, actors, plan} = args;
  const head = await readHead(reader);
  const hold = await readHoldSnapshot(reader, vault, args.subject.id);

  out.lines(
    wrap(
      "Dry run: no key, no gas, nothing broadcast. The phases are not staged — staging needs " +
        "transactions — so this asserts what it can for free: that the pure mirror in " +
        "agent/src/mandate.ts and the deployed contract agree, row by row, on live state. " +
        "An `allowed` in both columns where the row advertises a refusal is not a failure here; " +
        "it means the mandate currently on chain does not have that rule armed.",
      100,
    ),
  );

  const results: RowResult[] = [];
  for (const scenario of plan) {
    const caller = actors[scenario.caller];
    const mandate = await readMandateSnapshot(reader, vault, hold.merchant, caller);
    const mirror = predict(scenario, hold, caller, mandate, head.timestamp);
    const sim = await simulateAs(reader, {
      vault,
      caller,
      method: scenario.method,
      args: scenario.method === "void" ? [hold.id] : [hold.id, scenario.amount],
    });
    const contract = sim.ok ? "allowed" : sim.errorName;
    const mirrorAgrees = mirror === contract;
    results.push({
      scenario,
      // A dry run scores agreement, not staging: the advertised rule is
      // unreachable without the setup transactions, so it is printed for
      // context and not graded.
      outcome: mirrorAgrees ? "AGREES" : "MISLABELED",
      expected: scenario.expect.allow ? "allowed" : scenario.expect.rule,
      mirror,
      contract,
      mirrorAgrees,
      tx: undefined,
      errorName: sim.ok ? null : sim.errorName,
    });
  }
  return results;
}

/*//////////////////////////////////////////////////////////////
                              HELPERS
//////////////////////////////////////////////////////////////*/

/** The pure mirror's verdict, as the string the contract column is compared to. */
function predict(
  scenario: Scenario,
  hold: HoldSnapshot,
  caller: Address,
  mandate: MandateSnapshot,
  now: bigint,
): string {
  if (scenario.method === "void") {
    const verdict = checkVoid({hold, caller});
    return verdict.allowed ? "allowed" : verdict.rule;
  }
  const verdict = checkCapture({
    hold,
    caller,
    mandate: mandate.expiry === 0n ? undefined : mandate,
    now,
    amount: scenario.amount,
    close: scenario.method === "captureAndClose",
  });
  return verdict.allowed ? "allowed" : verdict.rule;
}

function callFor(scenario: Scenario, vault: Address, id: bigint): FiduciaCall {
  switch (scenario.method) {
    case "capture":
      return calls.capture(vault, {id, amount: scenario.amount});
    case "captureAndClose":
      return calls.captureAndClose(vault, {id, amount: scenario.amount});
    case "void":
      return calls.void(vault, {id});
    default:
      throw new Error(`Scenario #${scenario.n} uses ${scenario.method}, which the demo does not broadcast.`);
  }
}

function describeCall(scenario: Scenario, id: bigint): string {
  return scenario.method === "void"
    ? `void(${id})`
    : `${scenario.method}(${id}, ${formatTusd8(scenario.amount)} tUSD8)`;
}

/** Broadcast a setup transaction, print its link, and refuse to continue if it reverted. */
async function setupTx(
  args: {reader: Reader; out: Recorder; fees: PinnedFees},
  label: string,
  signer: Signer,
  call: FiduciaCall,
  gas: bigint,
): Promise<SentTx> {
  const {reader, out, fees} = args;
  out.line(`setup  ${label}`);
  const tx = await sendAndWait(reader, signer, {call, gas, fees});
  out.line(`       ${tx.status} · ${tx.gasUsed} gas · block ${tx.blockNumber}`);
  out.line(`       ${tx.explorer}`);
  if (tx.status !== "success") {
    throw new Error(`Setup transaction reverted: ${label}. See ${tx.explorer}. Cannot stage the demo.`);
  }
  return tx;
}

type HoldChoice =
  | {kind: "found"; hold: HoldSnapshot; why: string}
  | {kind: "none"; why: string};

/**
 * Pick the hold to run against, preferring one that already exists.
 *
 * The seeded holds are paid for. The faucet gives about 5 tUSD8 a day and the
 * payer's free balance is a fraction of that, so opening a fresh hold for every
 * demo run is a way to run out of test funds on the morning of a deadline.
 * The requirements are strict, though: the hold has to be `Active`, owned by
 * the payer and merchant whose keys this demo holds, far enough from its own
 * expiry to survive the run, and have enough left that the over-cap row cannot
 * revert for the wrong reason.
 */
async function pickHold(
  reader: Reader,
  vault: Address,
  args: {forced: bigint | undefined; payer: Address; merchant: Address; now: bigint},
): Promise<HoldChoice> {
  const {forced, payer, merchant, now} = args;

  if (forced !== undefined) {
    const hold = await readHoldSnapshot(reader, vault, forced);
    const problem = disqualify(hold, {payer, merchant, now});
    if (problem !== undefined) {
      throw new ConfigError(`--hold ${forced} cannot be used: ${problem}`);
    }
    return {kind: "found", hold, why: `chosen with --hold ${forced}`};
  }

  const nextId = await readNextHoldId(reader, vault);
  const reasons: string[] = [];
  for (let id = 1n; id < nextId; id += 1n) {
    const hold = await readHoldSnapshot(reader, vault, id);
    const problem = disqualify(hold, {payer, merchant, now});
    if (problem === undefined) {
      return {
        kind: "found",
        hold,
        why: `hold #${id} already exists and qualifies, so no new tUSD8 is escrowed for this run`,
      };
    }
    reasons.push(`#${id}: ${problem}`);
  }
  return {
    kind: "none",
    why: `No existing hold qualifies (${reasons.join("; ")}).`,
  };
}

function disqualify(
  hold: HoldSnapshot,
  args: {payer: Address; merchant: Address; now: bigint},
): string | undefined {
  if (hold.state !== HoldState.Active) return `${holdStateLabel(hold.state)}, not Active`;
  if (hold.payer.toLowerCase() !== args.payer.toLowerCase()) return "a different payer";
  if (hold.merchant.toLowerCase() !== args.merchant.toLowerCase()) return "a different merchant";
  if (hold.expiry <= args.now + MIN_HOLD_HEADROOM_SECONDS) {
    return `expires in ${hold.expiry - args.now}s, too soon for a run that waits out a mandate`;
  }
  const remaining = hold.amount - hold.captured;
  if (remaining < MIN_REMAINING) {
    return `only ${labelTusd8(remaining)} left, under the ${labelTusd8(MIN_REMAINING)} the fixtures need`;
  }
  return undefined;
}

/**
 * Open a hold of our own, only because nothing suitable existed.
 *
 * Deliberately tiny: {@link SELF_FUNDED_HOLD}. The payer's spare tUSD8 is a
 * scarce, rate-limited resource on this testnet, and a demo that quietly
 * escrows a large amount every run is a demo that stops working.
 */
async function openSubjectHold(args: {
  reader: Reader;
  out: Recorder;
  vault: Address;
  signers: {payer: Signer};
  fees: PinnedFees;
  merchant: Address;
  why: string;
}): Promise<HoldSnapshot> {
  const {reader, out, vault, signers, merchant} = args;

  out.line(args.why);
  out.line(
    `Opening one hold of ${labelTusd8(SELF_FUNDED_HOLD)} — kept deliberately tiny, because the payer's ` +
      `spare tUSD8 comes from a faucet capped at about 5 tUSD8 a day.`,
  );

  await setupTx(
    args,
    `approve(vault, ${formatTusd8(SELF_FUNDED_HOLD)} tUSD8)`,
    signers.payer,
    {
      to: TUSD8.address,
      data: encodeFunctionData({abi: erc20Abi, functionName: "approve", args: [vault, SELF_FUNDED_HOLD]}),
    },
    GAS.approve,
  );

  const head = await readHead(reader);
  const expiry = expiryFromNow(24 * 60 * 60, head.timestamp);
  const tx = await setupTx(
    args,
    `authorize(merchant, ${formatTusd8(SELF_FUNDED_HOLD)} tUSD8, 24h)`,
    signers.payer,
    encodeAuthorize(vault, {merchant, amount: SELF_FUNDED_HOLD, expiry}),
    GAS.authorize,
  );

  const receipt = await reader.getTransactionReceipt({hash: tx.hash});
  const opened = fiduciaEventsFromReceipt(receipt).find((e) => e.name === "HoldAuthorized");
  if (opened === undefined) {
    throw new Error(`authorize succeeded but emitted no HoldAuthorized event. See ${tx.explorer}.`);
  }
  out.line(`       opened hold #${opened.id}`);
  out.line();
  return readHoldSnapshot(reader, vault, opened.id);
}

/*//////////////////////////////////////////////////////////////
                             RENDERING
//////////////////////////////////////////////////////////////*/

function renderLiveTable(results: readonly RowResult[]): string[] {
  return renderTable(
    [
      {header: "#", align: "right"},
      {header: "scenario"},
      {header: "caller"},
      {header: "advertised rule"},
      {header: "outcome"},
      {header: "reverted with"},
      {header: "gas", align: "right"},
      {header: "block", align: "right"},
      {header: "tx"},
    ],
    results.map((r) => [
      String(r.scenario.n),
      r.scenario.title,
      r.scenario.caller,
      r.expected,
      r.outcome,
      r.errorName ?? "—",
      r.tx === undefined ? "—" : String(r.tx.gasUsed),
      r.tx === undefined ? "—" : String(r.tx.blockNumber),
      r.tx === undefined ? "not broadcast" : shortenHex(r.tx.hash, 10, 8),
    ]),
  );
}

function renderDryRunTable(results: readonly RowResult[]): string[] {
  return renderTable(
    [
      {header: "#", align: "right"},
      {header: "scenario"},
      {header: "caller"},
      {header: "advertised (needs setup)"},
      {header: "mirror, on live state"},
      {header: "contract, on live state"},
      {header: "agree"},
    ],
    results.map((r) => [
      String(r.scenario.n),
      r.scenario.title,
      r.scenario.caller,
      r.expected,
      r.mirror,
      r.contract,
      r.mirrorAgrees ? "yes" : "NO",
    ]),
  );
}

type Balances = {vault: bigint; payer: bigint; merchant: bigint; agent: bigint; owed: bigint; held: bigint};

async function snapshotBalances(
  reader: Reader,
  vault: Address,
  actors: {payer: Address; merchant: Address; agent: Address},
): Promise<Balances> {
  const [vaultBal, payer, merchant, agent, solvency] = await Promise.all([
    readTokenBalance(reader, TUSD8.address, vault),
    readTokenBalance(reader, TUSD8.address, actors.payer),
    readTokenBalance(reader, TUSD8.address, actors.merchant),
    readTokenBalance(reader, TUSD8.address, actors.agent),
    readSolvency(reader, vault),
  ]);
  return {vault: vaultBal, payer, merchant, agent, owed: solvency.owed, held: solvency.balance};
}

/**
 * Prove nothing leaked and the books still close.
 *
 * The only tUSD8 that should have moved is the captured total, from the vault
 * to the merchant. The agent's own balance must be unchanged — a mandate lets
 * an agent move money **to its merchant**, never to itself, and this is the
 * line that shows it rather than asserting it.
 */
function renderAccounting(
  before: Balances,
  after: Balances,
  results: readonly RowResult[],
  dryRun: boolean,
): string[] {
  const captured = results
    .filter((r) => r.outcome === "CAPTURED")
    .reduce((sum, r) => sum + r.scenario.amount, 0n);

  const delta = (a: bigint, b: bigint): string => {
    const d = b - a;
    return `${d > 0n ? "+" : d < 0n ? "−" : "±"}${formatTusd8(d < 0n ? -d : d)}`;
  };

  const booksClose = after.vault - before.vault === -captured && after.merchant - before.merchant === captured;

  return [
    ...heading("Accounting after the run", "·"),
    "",
    ...renderTable(
      [
        {header: "account"},
        {header: "before", align: "right"},
        {header: "after", align: "right"},
        {header: "change", align: "right"},
      ],
      [
        ["vault", formatTusd8(before.vault), formatTusd8(after.vault), delta(before.vault, after.vault)],
        ["merchant", formatTusd8(before.merchant), formatTusd8(after.merchant), delta(before.merchant, after.merchant)],
        ["payer", formatTusd8(before.payer), formatTusd8(after.payer), delta(before.payer, after.payer)],
        ["agent", formatTusd8(before.agent), formatTusd8(after.agent), delta(before.agent, after.agent)],
      ],
    ),
    "",
    ...renderKeyValues([
      ["captured by the agent", labelTusd8(captured)],
      [
        "agent's own balance",
        after.agent === before.agent
          ? `unchanged at ${labelTusd8(after.agent)} — a mandate moves money to the merchant, never to the agent`
          : `CHANGED by ${delta(before.agent, after.agent)}, which should be impossible`,
      ],
      [
        "solvency",
        `${formatTusd8(after.held)} held vs ${formatTusd8(after.owed)} owed — ` +
          `${after.held >= after.owed ? "healthy" : "UNDER-COLLATERALISED"}`,
      ],
      [
        "books",
        dryRun
          ? "nothing moved — this was a dry run"
          : booksClose
            ? `close: the vault is down exactly ${labelTusd8(captured)} and the merchant is up exactly ${labelTusd8(captured)}`
            : `DO NOT CLOSE: expected the vault down ${labelTusd8(captured)} and the merchant up the same`,
      ],
    ]),
  ];
}

function toProofRow(r: RowResult): ProofRow {
  return {
    n: r.scenario.n,
    scenario: r.scenario.title,
    outcome: r.outcome,
    errorName: r.errorName,
    hash: r.tx?.hash ?? null,
    gasUsed: r.tx === undefined ? null : r.tx.gasUsed.toString(),
    blockNumber: r.tx === undefined ? null : r.tx.blockNumber.toString(),
    explorer: r.tx?.explorer ?? null,
  };
}

/** Greedy wrap at word boundaries. For the claim paragraphs under the table. */
function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current === "") {
      current = word;
    } else if ([...current].length + 1 + [...word].length <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== "") lines.push(current);
  return lines;
}

/**
 * Resolve an actor's address, preferring the one its key actually derives.
 *
 * In an execute run the signer's address is the truth: an `AGENT_ADDRESS` that
 * disagrees with `AGENT_PRIVATE_KEY` would make every row's "caller" column a
 * lie. In a dry run there may be no key at all, so the environment and then the
 * committed defaults take over.
 */
function addressFor(
  role: keyof typeof KEY_NAMES,
  envNames: readonly string[],
  fallback: Address,
  dryRun: boolean,
): Address {
  if (!dryRun && hasKey(KEY_NAMES[role])) {
    return privateKeyToAccount(requireKey(KEY_NAMES[role], role)).address;
  }
  return resolveAddress(undefined, envNames, fallback, "agent/src/config.ts").value;
}

/*//////////////////////////////////////////////////////////////
                               ENTRY
//////////////////////////////////////////////////////////////*/

main()
  .then(finish)
  .catch((err: unknown) => {
    if (err instanceof UsageError || err instanceof ConfigError) {
      console.error(`\n${err.message}\n`);
      finish(2);
      return;
    }
    const friendly = humanizeTxError(err);
    console.error(`\n${friendly.title}`);
    if (friendly.hint) console.error(friendly.hint);
    console.error(`\n${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    finish(1);
  });

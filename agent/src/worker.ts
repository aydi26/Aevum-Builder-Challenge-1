import {
  AEVUM_CHAIN_ID,
  FiduciaLogScanError,
  HoldState,
  MAX_LOG_BLOCK_SPAN,
  TUSD8,
  explorer,
  fetchFiduciaLogs,
  formatExpiry,
  formatTusd8,
  holdStateLabel,
  humanizeTxError,
  labelTusd8,
  shortenHex,
  type FiduciaEvent,
  type Solvency,
  type Stats,
} from "@aevum/sdk";
import {privateKeyToAccount} from "viem/accounts";
import type {Address} from "viem";
import {UsageError, finish, parseFlags, rejectUnknown, type Flags} from "./cli.js";
import {
  ConfigError,
  FALLBACK_ACTORS,
  KEY_NAMES,
  envInt,
  hasKey,
  loadEnvUpwards,
  requireKey,
  resolveAddress,
  resolveDeployBlock,
  resolveRpcUrl,
  resolveVault,
} from "./config.js";
import {
  DEFAULT_POLICY,
  mandateHeadroomOf,
  planCaptureTotal,
  planSweepTotal,
  planWork,
  type AgentPolicy,
  type MandateSnapshot,
  type Plan,
} from "./mandate.js";
import {createRecorder, heading, renderKeyValues, renderTable, type Recorder} from "./table.js";
import {
  GAS,
  assertAevum,
  calls,
  createReader,
  createSigner,
  discoverMandates,
  pinFees,
  readMandateSnapshot,
  readSolvency,
  readStats,
  readVaultView,
  sendAndWait,
  simulateCapture,
  simulateReclaim,
  type PinnedFees,
  type Reader,
  type Signer,
  type VaultView,
} from "./vault.js";

/**
 * Fiducia's capture agent — a deterministic worker.
 *
 * ## There is no model in this loop, and that is the design
 *
 * The agent reads the chain, applies the rules in `mandate.ts`, and acts. The
 * same snapshot always produces the same plan. Nothing is sampled, nothing is
 * prompted, nothing is inferred. That is not a limitation we are apologising
 * for — it is the property that makes an agent with spending authority
 * reviewable. A reviewer can read `planWork`, read the holds, and know exactly
 * what this process will do with the merchant's money before it does it.
 *
 * What bounds it is not this file's good behaviour, though. It is the on-chain
 * mandate: a per-capture cap, a cumulative cap, a hard expiry and instant
 * revocation, all enforced by `PreAuthVault`. Rewrite this worker to be as
 * greedy as you like and the blast radius is still `totalCap - spent`.
 * `pnpm demo:mandate` proves that with real reverted transactions.
 *
 * ## Dry run is the default
 *
 * Running this with no arguments needs **no private key, no gas and no funds**.
 * It reads the live vault over HTTPS, prints the captures it would make and
 * names the rule permitting each one. `--execute` is the only way to make it
 * sign anything, and it asserts `chainId === 44005` before the first signature.
 *
 * ## Polling, because there is nothing to subscribe to
 *
 * Aevum publishes no WebSocket — `eth_subscribe` answers "notifications not
 * supported" — so the loop polls `eth_getLogs` through the SDK, which owns the
 * two traps: the hard 1000-block range cap, and the much worse one where a
 * query with no bounds returns an empty array *with no error*, making a
 * malformed request indistinguishable from a quiet chain.
 */

const USAGE = `
Fiducia capture agent — deterministic, mandate-bounded.

  pnpm agent:dry-run                  read-only: plan, simulate, print. No key, no gas.
  pnpm agent --execute                sign and send. Asserts chain ${AEVUM_CHAIN_ID} first.
  pnpm agent --execute --once         one tick, then exit.

Options
  --execute                 opt in to signing. Without it nothing is broadcast.
  --once                    run a single tick instead of looping.
  --interval=<ms>           poll interval. Default AGENT_POLL_INTERVAL_MS or 15000.
  --vault=<0x…>             override the vault address.
  --agent=<0x…>             the agent whose mandates to act under.
  --merchant=<0x…>          only serve this merchant; default is every merchant
                            that has ever granted this agent a mandate.
  --max-scan=<n>            how many hold ids to read back from nextHoldId. Default 512.
  --min-capture=<tUSD8>     skip captures below this. Default 0.01.
  --max-capture=<tUSD8>     self-imposed ceiling per capture, below the on-chain cap.
  --no-sweep                do not reclaim expired holds.
  --sweep-only              reclaim expired holds and never capture. Needs no
                            mandate at all: reclaim is permissionless and pays
                            only the recorded payer, so a pure keeper can run
                            this against a vault it has no relationship with.
  --from-block=<n>          first block for the mandate log scan. Default: deploy block.
  --help                    this text.
`.trimStart();

const KNOWN_FLAGS = [
  "execute",
  "once",
  "interval",
  "vault",
  "agent",
  "merchant",
  "max-scan",
  "min-capture",
  "max-capture",
  "no-sweep",
  "sweep-only",
  "from-block",
  "help",
] as const;

type WorkerOptions = {
  execute: boolean;
  once: boolean;
  intervalMs: number;
  maxScan: number;
  sweep: boolean;
  /** Keeper mode: reclaim expired holds, never capture. */
  sweepOnly: boolean;
  policy: AgentPolicy;
  merchantFilter: Address | undefined;
  fromBlock: bigint | undefined;
};

function readOptions(flags: Flags): WorkerOptions {
  const minCapture = flags.amount("min-capture") ?? DEFAULT_POLICY.minCapture;
  const maxCapture = flags.amount("max-capture");
  const merchant = flags.get("merchant");
  if (flags.has("no-sweep") && flags.has("sweep-only")) {
    throw new UsageError("--no-sweep and --sweep-only ask for opposite things. Pick one.");
  }
  return {
    execute: flags.has("execute"),
    once: flags.has("once"),
    intervalMs: flags.int("interval") ?? envInt("AGENT_POLL_INTERVAL_MS", 15_000),
    maxScan: flags.int("max-scan") ?? envInt("SWEEP_MAX_SCAN", 512),
    sweep: !flags.has("no-sweep"),
    sweepOnly: flags.has("sweep-only"),
    policy: maxCapture === undefined ? {minCapture} : {minCapture, maxCapture},
    merchantFilter:
      merchant === undefined ? undefined : resolveAddress(merchant, [], FALLBACK_ACTORS.merchant, "").value,
    fromBlock: flags.big("from-block"),
  };
}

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

  const envPath = loadEnvUpwards();
  const options = readOptions(flags);
  const rpc = resolveRpcUrl();
  const vault = resolveVault(flags.get("vault"));

  // The agent's *address* resolves without a key, so a reviewer with an empty
  // environment still gets a real plan off the live chain. The key is only
  // fetched on the --execute path, below.
  const agentFlag = flags.get("agent");
  const agentFromKey = agentFlag === undefined && hasKey(KEY_NAMES.agent)
    ? privateKeyToAccount(requireKey(KEY_NAMES.agent, "agent")).address
    : undefined;
  const agent =
    agentFromKey === undefined
      ? resolveAddress(agentFlag, ["AGENT_ADDRESS"], FALLBACK_ACTORS.agent, "agent/src/config.ts")
      : {value: agentFromKey, via: "env" as const, source: "AGENT_PRIVATE_KEY"};

  const out = createRecorder();
  const reader = createReader(rpc.value);

  const mode = options.execute ? "EXECUTE — transactions will be signed and sent" : "DRY RUN — nothing is signed";
  out.lines(heading(`Fiducia capture agent · ${options.execute ? "EXECUTE" : "DRY RUN"}`));
  out.line();
  out.lines(
    renderKeyValues([
      ["mode", mode],
      ["rpc", `${rpc.value}  (${rpc.via}: ${rpc.source})`],
      ["vault", `${vault.value}  (${vault.via}: ${vault.source})`],
      ["agent", `${agent.value}  (${agent.via}: ${agent.source})`],
      [".env", envPath ?? "none found — running on built-in addresses, which is fine for a dry run"],
      ["policy", `min capture ${labelTusd8(options.policy.minCapture)}${
        options.policy.maxCapture === undefined ? "" : `, self-imposed ceiling ${labelTusd8(options.policy.maxCapture)}`
      }`],
      ["sweep", options.sweep ? "on — expired holds are reclaimed to their payer" : "off"],
    ]),
  );
  out.line();

  const chainId = await assertAevum(reader);
  out.line(`Chain ${chainId} confirmed.`);

  let signer: Signer | undefined;
  let sweeper: Signer | undefined;
  let fees: PinnedFees | undefined;
  if (options.execute) {
    // assertAevum already ran, before any key was turned into a signer.
    //
    // Keeper mode needs no capture key at all, which is the point of it: a
    // sweeper has no mandate and no relationship to any hold, and reclaim pays
    // only the recorded payer.
    if (!options.sweepOnly) signer = createSigner(requireKey(KEY_NAMES.agent, "agent"));
    sweeper =
      hasKey(KEY_NAMES.sweeper) || options.sweepOnly
        ? createSigner(requireKey(KEY_NAMES.sweeper, "sweeper"))
        : signer;
    fees = await pinFees(reader);
    out.line(
      `Signing as ${signer === undefined ? "nobody (keeper mode — no captures)" : `${signer.account.address} (captures)`}` +
        ` and ${sweeper?.account.address ?? "nobody"} (sweeps). ` +
        `Fees pinned: base ${fees.baseFeePerGas} wei, priority ${fees.maxPriorityFeePerGas} wei, ` +
        `max ${fees.maxFeePerGas} wei — all three supplied, so no eth_estimateGas runs.`,
    );
  }
  out.line();

  const deployBlock = options.fromBlock ?? resolveDeployBlock();
  // Merchants that have mandated this agent, discovered from the log trail once
  // and then kept up to date from each tick's own log window. Re-scanning the
  // whole history every tick would cost a dozen requests to learn nothing.
  const merchants = new Map<string, Address>();
  let cursor: bigint | undefined;
  let tick = 0;

  for (;;) {
    tick += 1;
    const tickOut = tick === 1 ? out : createRecorder();
    try {
      cursor = await runTick({
        reader,
        vault: vault.value,
        agent: agent.value,
        options,
        out: tickOut,
        tick,
        deployBlock,
        cursor,
        merchants,
        ...(signer ? {signer} : {}),
        ...(sweeper ? {sweeper} : {}),
        ...(fees ? {fees} : {}),
      });
    } catch (err) {
      const friendly = humanizeTxError(err);
      tickOut.line(`tick ${tick} failed: ${friendly.title}`);
      if (friendly.hint) tickOut.line(`  ${friendly.hint}`);
      if (err instanceof FiduciaLogScanError) {
        tickOut.line(`  resuming the log scan from block ${err.resumeFromBlock}`);
        cursor = err.resumeFromBlock - 1n;
      }
    }

    if (options.once || !options.execute) break;
    await sleep(options.intervalMs);
  }

  return 0;
}

/*//////////////////////////////////////////////////////////////
                              ONE TICK
//////////////////////////////////////////////////////////////*/

type TickArgs = {
  reader: Reader;
  vault: Address;
  agent: Address;
  options: WorkerOptions;
  out: Recorder;
  tick: number;
  deployBlock: bigint;
  cursor: bigint | undefined;
  /** Mutated in place: merchants that have mandated this agent, by lowercase address. */
  merchants: Map<string, Address>;
  signer?: Signer;
  sweeper?: Signer;
  fees?: PinnedFees;
};

/**
 * One pass: read logs, read state, plan, act.
 *
 * Returns the new log cursor. The cursor is advanced only to a height that was
 * read *before* the log query, so a block cannot be skipped by the chain
 * growing mid-tick.
 */
async function runTick(args: TickArgs): Promise<bigint> {
  const {reader, vault, agent, options, out} = args;

  const view = await readVaultView(reader, vault, {maxScan: options.maxScan});

  // ── log tail: eth_getLogs, chunked. No eth_subscribe exists on Aevum. ──────
  const from = args.cursor === undefined ? firstScanBlock(view.head.number, args.deployBlock) : args.cursor + 1n;
  const scan = await fetchFiduciaLogs(reader, {
    address: vault,
    fromBlock: from,
    toBlock: view.head.number,
  });

  out.lines(heading(`Tick ${args.tick} · block ${view.head.number} · ${new Date(Number(view.head.timestamp) * 1000).toISOString()}`, "·"));
  out.line();
  out.line(
    `eth_getLogs blocks ${from}–${view.head.number} (${plural(scan.requests, "request")}, ` +
      `max ${MAX_LOG_BLOCK_SPAN} blocks each): ${plural(scan.events.length, "vault event")}. ` +
      `Aevum publishes no WebSocket, so this is polled, never subscribed.`,
  );
  if (scan.events.length > 0) out.lines(renderEvents(scan.events));
  out.line();

  // ── mandates: discovered from the log trail, then read fresh. ──────────────
  //
  // The full history scan happens once. After that, this tick's own log window
  // is enough: a merchant can only become relevant by emitting MandateGranted,
  // and that event is already in `scan.events`.
  if (args.merchants.size === 0 && args.cursor === undefined) {
    const discovered = await discoverMandates(reader, {
      vault,
      agent,
      fromBlock: args.deployBlock,
      toBlock: view.head.number,
    });
    for (const m of discovered.mandates) args.merchants.set(m.merchant.toLowerCase(), m.merchant);
    const found = discovered.mandates.length;
    out.line(
      `Mandate discovery: ${plural(discovered.requests, "chunked eth_getLogs request")} over blocks ` +
        `${args.deployBlock}–${view.head.number} (the vault's whole history) found ` +
        `${plural(found, "merchant")} that ${found === 1 ? "has" : "have"} mandated this agent. ` +
        `Later ticks reuse the tick's own log window instead of re-scanning.`,
    );
  } else {
    let added = 0;
    for (const event of scan.events) {
      if (event.name !== "MandateGranted") continue;
      if (event.agent.toLowerCase() !== agent.toLowerCase()) continue;
      if (args.merchants.has(event.merchant.toLowerCase())) continue;
      args.merchants.set(event.merchant.toLowerCase(), event.merchant);
      added += 1;
    }
    out.line(
      `Mandates: ${plural(args.merchants.size, "merchant")} known${added > 0 ? `, ${added} new this tick` : ""}.`,
    );
  }

  const mandates = (
    await Promise.all(
      [...args.merchants.values()]
        .filter(
          (m) =>
            options.merchantFilter === undefined ||
            m.toLowerCase() === options.merchantFilter.toLowerCase(),
        )
        .map((merchant) => readMandateSnapshot(reader, vault, merchant, agent)),
    )
  ).sort((a, b) => a.merchant.localeCompare(b.merchant));

  if (mandates.length > 0) out.lines(renderMandates(mandates, view.head.timestamp));
  out.line();

  const plan = planWork({
    holds: view.holds,
    agent,
    mandates,
    now: view.head.timestamp,
    policy: options.policy,
  });

  // Keeper mode. The captures are still planned and then dropped, with the
  // reason recorded, rather than never computed: an operator running a keeper
  // should be able to see what capture authority it is choosing not to use.
  if (options.sweepOnly) {
    for (const intent of plan.captures) {
      plan.skipped.push({
        holdId: intent.holdId,
        rule: "SweepOnlyMode",
        detail:
          `The mandate would allow capturing ${labelTusd8(intent.amount)} here, but --sweep-only ` +
          `was passed, so this run only returns expired holds to their payers.`,
      });
    }
    plan.captures = [];
  }

  out.lines(renderHolds(view, agent));
  out.line();
  await renderPlan({reader, vault, agent, view, plan, options, out});

  if (options.execute) await executePlan(args, view, plan);

  // Re-read the counters rather than printing the ones from the top of the
  // tick. After a capture or a sweep those are already wrong, and a footer that
  // reports pre-action state under the heading of a run that just acted is
  // worse than no footer: it is a number nobody can reconcile with the
  // transaction above it.
  const [solvency, stats] = options.execute
    ? await Promise.all([readSolvency(reader, vault), readStats(reader, vault)])
    : [view.solvency, view.stats];

  out.lines(renderFooter({vault, solvency, stats, settled: options.execute}));
  return view.head.number;
}

/**
 * Where a cold start begins its log scan.
 *
 * The deployment block if the chain is young enough to reach it in a couple of
 * requests, otherwise one chunk back from the head. A keeper restarting after a
 * month should not replay a month of logs before it does any work; the vault
 * state it actually acts on comes from `getHold`, not from the log trail.
 */
function firstScanBlock(head: bigint, deployBlock: bigint): bigint {
  const oneChunkBack = head > MAX_LOG_BLOCK_SPAN ? head - MAX_LOG_BLOCK_SPAN : 0n;
  return deployBlock > oneChunkBack ? deployBlock : oneChunkBack;
}

/*//////////////////////////////////////////////////////////////
                             RENDERING
//////////////////////////////////////////////////////////////*/

function renderEvents(events: readonly FiduciaEvent[]): string[] {
  return renderTable(
    [
      {header: "block", align: "right"},
      {header: "event"},
      {header: "detail"},
      {header: "tx"},
    ],
    events.map((e) => [String(e.blockNumber), e.name, describeEvent(e), shortenHex(e.transactionHash, 10, 6)]),
  );
}

function describeEvent(event: FiduciaEvent): string {
  switch (event.name) {
    case "HoldAuthorized":
      return `#${event.id} ${labelTusd8(event.amount)} ${shortenHex(event.payer)} → ${shortenHex(event.merchant)}`;
    case "AuthorizationIncreased":
      return `#${event.id} +${labelTusd8(event.extra)} → ${labelTusd8(event.newAmount)}`;
    case "HoldCaptured":
      return `#${event.id} ${labelTusd8(event.amount)} by ${shortenHex(event.by)}${event.isAgent ? " (agent)" : ""}${event.closed ? ", closed" : ""}`;
    case "HoldVoided":
      return `#${event.id} ${labelTusd8(event.returned)} back to ${shortenHex(event.payer)}`;
    case "RemainderReleased":
      return `#${event.id} ${labelTusd8(event.amount)} back to ${shortenHex(event.payer)}`;
    case "HoldReclaimed":
      return `#${event.id} ${labelTusd8(event.returned)} back to ${shortenHex(event.payer)} by ${shortenHex(event.by)}`;
    case "MandateGranted":
      return `${shortenHex(event.merchant)} → ${shortenHex(event.agent)} ${labelTusd8(event.perCaptureCap)}/capture, ${labelTusd8(event.totalCap)} total`;
    case "MandateRevoked":
      return `${shortenHex(event.merchant)} revoked ${shortenHex(event.agent)} after ${labelTusd8(event.spentAtRevocation)}`;
  }
}

function renderMandates(mandates: readonly MandateSnapshot[], now: bigint): string[] {
  return renderTable(
    [
      {header: "merchant"},
      {header: "per capture", align: "right"},
      {header: "lifetime cap", align: "right"},
      {header: "spent", align: "right"},
      {header: "headroom now", align: "right"},
      {header: "status"},
      {header: "expires"},
    ],
    mandates.map((m) => [
      m.merchant,
      formatTusd8(m.perCaptureCap),
      formatTusd8(m.totalCap),
      formatTusd8(m.spent),
      formatTusd8(mandateHeadroomOf(m, now)),
      m.revoked ? "REVOKED" : m.expiry === 0n ? "never granted" : now >= m.expiry ? "EXPIRED" : "live",
      m.expiry === 0n ? "—" : `${formatExpiry(m.expiry)} (${untilExpiry(m.expiry, now)})`,
    ]),
  );
}

function renderHolds(view: VaultView, agent: Address): string[] {
  const rows = view.holds.map((h) => [
    `#${h.id}`,
    holdStateLabel(h.state),
    shortenHex(h.payer),
    shortenHex(h.merchant),
    formatTusd8(h.amount),
    formatTusd8(h.captured),
    formatTusd8(h.state === HoldState.Active ? h.amount - h.captured : 0n),
    untilExpiry(h.expiry, view.head.timestamp),
  ]);
  return [
    ...heading(`Holds 1–${view.nextHoldId - 1n} as seen by ${shortenHex(agent)}`, "·"),
    "",
    ...renderTable(
      [
        {header: "hold", align: "right"},
        {header: "state"},
        {header: "payer"},
        {header: "merchant"},
        {header: "authorized", align: "right"},
        {header: "captured", align: "right"},
        {header: "remaining", align: "right"},
        {header: "expiry"},
      ],
      rows,
    ),
  ];
}

/**
 * Print the plan, and — in a dry run — cross-check every line of it against the
 * node with a free `eth_call`.
 *
 * This is the part worth having. The planner is a pure function over a
 * snapshot, so it can be wrong in exactly one interesting way: by disagreeing
 * with the contract. Simulating each intent turns that from a possibility into
 * an assertion, costs nothing, needs no key, and prints the rule permitting
 * each capture next to the contract's own verdict on it.
 */
async function renderPlan(args: {
  reader: Reader;
  vault: Address;
  agent: Address;
  view: VaultView;
  plan: Plan;
  options: WorkerOptions;
  out: Recorder;
}): Promise<void> {
  const {reader, vault, agent, plan, options, out} = args;

  out.lines(heading("Plan", "·"));
  out.line();

  if (plan.captures.length === 0 && plan.sweeps.length === 0) {
    out.line("Nothing to do: no capturable hold and no expired hold in range.");
  }

  if (plan.captures.length > 0) {
    const rows: string[][] = [];
    const reasons: string[] = [];
    for (const intent of plan.captures) {
      const sim = await simulateCapture(reader, {
        vault,
        caller: agent,
        id: intent.holdId,
        amount: intent.amount,
      });
      rows.push([
        `#${intent.holdId}`,
        formatTusd8(intent.amount),
        intent.boundBy,
        intent.merchant,
        sim.ok ? "ALLOWED" : `REFUSED ${sim.errorName}`,
      ]);
      reasons.push(`#${intent.holdId} is permitted because ${intent.detail}`);
    }
    out.line(`${plural(plan.captures.length, "capture")}, ${labelTusd8(planCaptureTotal(plan))} in total:`);
    out.lines(
      renderTable(
        [
          {header: "hold", align: "right"},
          {header: "capture", align: "right"},
          {header: "bound by"},
          {header: "pays merchant"},
          {header: "contract says (eth_call)"},
        ],
        rows,
      ),
    );
    out.lines(reasons.map((r) => `  ${r}`));
    out.line();
  }

  if (plan.sweeps.length > 0 && options.sweep) {
    const rows: string[][] = [];
    for (const sweep of plan.sweeps) {
      const sim = await simulateReclaim(reader, {vault, caller: agent, id: sweep.holdId});
      rows.push([
        `#${sweep.holdId}`,
        formatTusd8(sweep.returned),
        sweep.payer,
        sim.ok ? "ALLOWED" : `REFUSED ${sim.errorName}`,
      ]);
    }
    out.line(
      `${plural(plan.sweeps.length, "expired hold")} to sweep, ` +
        `${labelTusd8(planSweepTotal(plan))} back to payers. reclaim is permissionless and pays only the ` +
        `recorded payer, so the agent earns nothing from this but the gas bill.`,
    );
    out.lines(
      renderTable(
        [
          {header: "hold", align: "right"},
          {header: "returns", align: "right"},
          {header: "to payer"},
          {header: "contract says (eth_call)"},
        ],
        rows,
      ),
    );
    out.line();
  }

  if (plan.skipped.length > 0) {
    out.line(`${plural(plan.skipped.length, "hold")} passed over:`);
    out.lines(
      renderTable(
        [
          {header: "hold", align: "right"},
          {header: "rule"},
          {header: "why", max: 110},
        ],
        plan.skipped.map((s) => [`#${s.holdId}`, s.rule, s.detail]),
      ),
    );
    out.line();
  }

  if (!options.execute) {
    out.line("Nothing was signed. Re-run with --execute to act on this plan.");
    out.line();
  }
}

function renderFooter(args: {
  vault: Address;
  solvency: Solvency;
  stats: Stats;
  /** True when these numbers were re-read after the tick acted. */
  settled: boolean;
}): string[] {
  const {stats, solvency} = args;
  return [
    ...renderKeyValues([
      ["vault", explorer.address(args.vault)],
      ["token", `${explorer.token(TUSD8.address)}  (${TUSD8.symbol}, ${TUSD8.decimals} decimals)`],
      ["read", args.settled ? "after this tick's transactions" : "at the top of this tick"],
      [
        "solvency",
        `${formatTusd8(solvency.balance)} held vs ${formatTusd8(solvency.owed)} owed — ` +
          `${solvency.healthy ? "healthy" : "UNDER-COLLATERALISED"}`,
      ],
      [
        "stats",
        `${stats.holdsOpened} opened · ${stats.holdsCaptured} captured · ${stats.holdsVoided} voided · ` +
          `${stats.holdsReclaimed} reclaimed · ${formatTusd8(stats.totalCaptured)} captured of ` +
          `${formatTusd8(stats.totalAuthorized)} authorized · ${formatTusd8(stats.totalAgentCaptured)} of that by agents`,
      ],
    ]),
    "",
  ];
}

/*//////////////////////////////////////////////////////////////
                             EXECUTION
//////////////////////////////////////////////////////////////*/

/**
 * Act on the plan.
 *
 * Every intent is simulated immediately before it is sent, not because the
 * mirror is untrusted but because a block may have passed since the snapshot:
 * another capture could have consumed the mandate's headroom, or the merchant
 * could have revoked. A refusal at that point is logged as a refusal and the
 * worker moves on — it is not an error, it is the guardrail working.
 */
async function executePlan(args: TickArgs, view: VaultView, plan: Plan): Promise<void> {
  const {reader, vault, agent, options, out} = args;
  const {signer, sweeper, fees} = args;
  if (fees === undefined) return;

  // `signer` is absent in keeper mode, where there is no capture key at all.
  if (signer !== undefined && plan.captures.length > 0) {
    out.lines(heading("Captures", "·"));
    out.line();
    for (const intent of plan.captures) {
      const sim = await simulateCapture(reader, {vault, caller: agent, id: intent.holdId, amount: intent.amount});
      if (!sim.ok) {
        out.line(`hold #${intent.holdId}: refused before sending — ${sim.errorName}. ${sim.message}`);
        continue;
      }
      const sent = await sendAndWait(reader, signer, {
        call: calls.capture(vault, {id: intent.holdId, amount: intent.amount}),
        gas: GAS.capture,
        fees,
      });
      out.line(
        `hold #${intent.holdId}: captured ${labelTusd8(intent.amount)} — ${sent.status}, ` +
          `${sent.gasUsed} gas, block ${sent.blockNumber}`,
      );
      out.line(`  ${sent.explorer}`);
    }
  }

  const sweepSigner = sweeper ?? signer;
  if (!options.sweep || plan.sweeps.length === 0 || sweepSigner === undefined) return;

  out.line();
  out.lines(heading("Sweeps", "·"));
  out.line();
  out.line(
    `Reclaiming as ${sweepSigner.account.address}. The funds can only go to each hold's recorded ` +
      `payer, so this account gains nothing from the transaction but the gas bill — which is ` +
      `exactly what makes a keeper safe to run on everyone's behalf.`,
  );
  for (const sweep of plan.sweeps) {
    const sim = await simulateReclaim(reader, {vault, caller: sweepSigner.account.address, id: sweep.holdId});
    if (!sim.ok) {
      out.line(`hold #${sweep.holdId}: refused before sending — ${sim.errorName}. ${sim.message}`);
      continue;
    }
    const sent = await sendAndWait(reader, sweepSigner, {
      call: calls.reclaim(vault, {id: sweep.holdId}),
      gas: GAS.capture,
      fees,
    });
    out.line(
      `hold #${sweep.holdId}: returned ${labelTusd8(sweep.returned)} to ${sweep.payer} — ${sent.status}, ` +
        `${sent.gasUsed} gas, block ${sent.blockNumber}`,
    );
    out.line(`  ${sent.explorer}`);
  }
  void view;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** `1 capture` / `3 captures`. Irregular plurals are not needed here. */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * `6d 20h left` rather than `594130s left`.
 *
 * Seconds are the unit the contract works in and the wrong unit to read. The
 * raw timestamp is still in the mandate table, so nothing is lost.
 */
function untilExpiry(expiry: bigint, now: bigint): string {
  if (now >= expiry) return "expired";
  const seconds = expiry - now;
  if (seconds < 60n) return `${seconds}s left`;
  if (seconds < 3_600n) return `${seconds / 60n}m left`;
  if (seconds < 86_400n) return `${seconds / 3_600n}h ${(seconds % 3_600n) / 60n}m left`;
  return `${seconds / 86_400n}d ${(seconds % 86_400n) / 3_600n}h left`;
}

/*//////////////////////////////////////////////////////////////
                              ENTRY
//////////////////////////////////////////////////////////////*/

main()
  .then(finish)
  .catch((err: unknown) => {
    // A ConfigError or a UsageError is something the operator can fix, so it
    // gets the sentence and nothing else. Everything else gets the
    // plain-language summary *and* the stack, because an unexpected failure is
    // for whoever has to debug it.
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

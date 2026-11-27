import {
  AEVUM_CHAIN_ID,
  HoldState,
  TUSD8,
  encodeAuthorize,
  erc20Abi,
  expiryFromNow,
  formatExpiry,
  holdStateLabel,
  hold8EventsFromReceipt,
  humanizeTxError,
  labelTusd8,
  readSolvency,
  tusd8,
} from "@aevum/sdk";
import {privateKeyToAccount} from "viem/accounts";
import {encodeFunctionData} from "viem";
import {UsageError, finish, parseFlags, rejectUnknown} from "./cli.js";
import {ConfigError, KEY_NAMES, loadEnvUpwards, requireKey, resolveRpcUrl, resolveVault} from "./config.js";
import {checkReclaim} from "./mandate.js";
import {isoNow, saveProof, type ProofRun} from "./proof.js";
import {createRecorder, heading, renderKeyValues} from "./table.js";
import {
  GAS,
  assertAevum,
  calls,
  createReader,
  createSigner,
  pinFees,
  readHead,
  readHoldSnapshot,
  readTokenBalance,
  sendAndWait,
  simulateReclaim,
  waitForChainTime,
} from "./vault.js";

/**
 * `pnpm demo:sweep` — the other half of the agent, proved the same way.
 *
 * The guardrail table in `demo-mandate.ts` proves what the agent *cannot* do.
 * This proves the thing it does for nobody's benefit but the payer's: unwinding
 * an expired hold.
 *
 * ## Why this is the interesting half
 *
 * `reclaim` is permissionless. Anyone may call it, and the funds can only ever
 * go to the hold's recorded payer — so the caller gains nothing but the gas
 * bill. That is a strange-looking design choice until you ask what happens to a
 * payer who loses their key: if only they could reclaim, their funds would sit
 * escrowed until the merchant felt like voiding. Permissionless release means an
 * expired hold always unwinds, and it is what lets a keeper run on everyone's
 * behalf.
 *
 * Saying that is cheap. So this script opens a hold, waits for the chain's own
 * clock to pass its expiry, and reclaims it **from a key with no relationship
 * to the hold at all** — not the payer, not the merchant, not a mandated agent.
 * Then it checks the payer is exactly whole again.
 *
 * ## Cost
 *
 * Net zero in tUSD8, by construction: the whole amount comes back to the payer
 * in the same run. The default is 0.05 tUSD8 anyway, because the payer's spare
 * balance comes from a faucet capped around 5 tUSD8 a day and a demo that
 * escrows generously is a demo that stops working before the deadline.
 */

const USAGE = `
pnpm demo:sweep — prove an expired hold unwinds to its payer, from a stranger's key.

  pnpm demo:sweep                      run for real on Aevum testnet (chain ${AEVUM_CHAIN_ID})
  pnpm demo:sweep --dry-run            print the plan, transact nothing
  pnpm demo:sweep --save proof/sweep/  also write table.txt and run.json

Options
  --amount=<tUSD8>   how much to escrow. Default 0.05. All of it comes back.
  --seconds=<n>      how long the hold lives. Default 60.
  --dry-run          print what would happen and exit. No key, no gas.
  --save=<dir>       write table.txt + run.json, plus a timestamped copy in <dir>/runs/.
  --help             this text.
`.trimStart();

const KNOWN_FLAGS = ["amount", "seconds", "dry-run", "save", "vault", "help"] as const;

/** Short enough to watch, long enough that the two setup transactions land first. */
const DEFAULT_SECONDS = 60;
const DEFAULT_AMOUNT = tusd8("0.05");
/** A hold has to outlive its own setup transactions. */
const MIN_SECONDS = 30;

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2), KNOWN_FLAGS);
  rejectUnknown(flags, USAGE);
  if (flags.has("help")) {
    console.log(USAGE);
    return 0;
  }

  const dryRun = flags.has("dry-run");
  const saveDir = flags.get("save") ?? (flags.has("save") ? "proof/sweep" : undefined);
  const amount = flags.amount("amount") ?? DEFAULT_AMOUNT;
  const seconds = flags.int("seconds") ?? DEFAULT_SECONDS;
  if (seconds < MIN_SECONDS) {
    throw new UsageError(
      `--seconds must be at least ${MIN_SECONDS}: the approve and authorize transactions have to ` +
        `land before the hold expires, or authorize itself reverts ExpiryInPast.`,
    );
  }
  if (amount <= 0n) throw new UsageError("--amount has to be above zero.");

  const startedAt = isoNow();
  const envPath = loadEnvUpwards();
  const rpc = resolveRpcUrl();
  const vault = resolveVault(flags.get("vault"));
  const reader = createReader(rpc.value);
  const out = createRecorder();

  out.lines(heading(`Hold8 — an expired hold unwinds to its payer${dryRun ? " (DRY RUN)" : ""}`));
  out.line();

  const chainId = await assertAevum(reader);
  const head = await readHead(reader);

  out.lines(
    renderKeyValues([
      ["chain", `${chainId} (Aevum testnet) · head block ${head.number} · chain time ${head.timestamp}`],
      ["vault", vault.value],
      [".env", envPath ?? "none found"],
      ["escrow", `${labelTusd8(amount)}, returned in full — this run is net zero in tUSD8`],
      ["hold life", `${seconds}s`],
    ]),
  );
  out.line();

  if (dryRun) {
    out.lines([
      `Would open a ${labelTusd8(amount)} hold from the payer in favour of the merchant, with an`,
      `expiry ${seconds}s out; wait for the chain's own clock to pass it; then call reclaim from the`,
      `sweeper key, which is neither the payer, nor the merchant, nor a mandated agent. Staging that`,
      `needs transactions, so a dry run stops here rather than pretending.`,
      "",
      `Run without --dry-run to do it. Nothing but gas is spent: the escrow returns to the payer.`,
    ]);
    return 0;
  }

  // assertAevum has already run, so no key becomes a signer on the wrong chain.
  const payer = createSigner(requireKey(KEY_NAMES.payer, "payer"));
  const sweeperKey = requireKey(KEY_NAMES.sweeper, "sweeper");
  const sweeper = createSigner(sweeperKey);
  const merchantAddress = privateKeyToAccount(requireKey(KEY_NAMES.merchant, "merchant")).address;
  const fees = await pinFees(reader);

  const payerBefore = await readTokenBalance(reader, TUSD8.address, payer.account.address);

  // ── open a hold that will expire while we watch ────────────────────────────
  out.lines(heading("Open a short-lived hold", "·"));
  out.line();

  const approve = await sendAndWait(reader, payer, {
    call: {
      to: TUSD8.address,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [vault.value, amount],
      }),
    },
    gas: GAS.approve,
    fees,
  });
  out.line(`approve(vault, ${labelTusd8(amount)}) — ${approve.status}, ${approve.gasUsed} gas`);
  out.line(`  ${approve.explorer}`);
  if (approve.status !== "success") throw new Error(`approve reverted. See ${approve.explorer}.`);

  const openHead = await readHead(reader);
  const expiry = expiryFromNow(seconds, openHead.timestamp);
  const authorize = await sendAndWait(reader, payer, {
    call: encodeAuthorize(vault.value, {merchant: merchantAddress, amount, expiry}),
    gas: GAS.authorize,
    fees,
  });
  out.line(
    `authorize(merchant, ${labelTusd8(amount)}, expires ${formatExpiry(expiry)}) — ` +
      `${authorize.status}, ${authorize.gasUsed} gas`,
  );
  out.line(`  ${authorize.explorer}`);
  if (authorize.status !== "success") throw new Error(`authorize reverted. See ${authorize.explorer}.`);

  const receipt = await reader.getTransactionReceipt({hash: authorize.hash});
  const opened = hold8EventsFromReceipt(receipt).find((e) => e.name === "HoldAuthorized");
  if (opened === undefined) {
    throw new Error(`authorize succeeded but emitted no HoldAuthorized. See ${authorize.explorer}.`);
  }
  out.line(`  opened hold #${opened.id}, ${labelTusd8(opened.amount)} escrowed`);
  out.line();

  // ── reclaim before expiry must be refused ──────────────────────────────────
  const early = await simulateReclaim(reader, {
    vault: vault.value,
    caller: sweeper.account.address,
    id: opened.id,
  });
  const earlyMirror = checkReclaim({
    hold: await readHoldSnapshot(reader, vault.value, opened.id),
    now: (await readHead(reader)).timestamp,
  });
  const earlyRule = earlyMirror.allowed ? "allowed" : earlyMirror.rule;
  const earlyContract = early.ok ? "allowed" : early.errorName;
  out.line(
    `Before expiry, reclaim is refused: mirror says ${earlyRule}, the contract says ${earlyContract}.` +
      `${early.ok ? "" : ` ${early.message}`}`,
  );
  if (early.ok || earlyContract !== "HoldNotYetExpired" || earlyRule !== "HoldNotYetExpired") {
    out.line("FAIL — a hold that has not expired should not be reclaimable.");
    return 1;
  }
  out.line();

  // ── wait out the chain's clock ─────────────────────────────────────────────
  out.lines(heading("Wait for the chain's own clock", "·"));
  out.line();
  out.line(`Hold #${opened.id} expires at chain time ${expiry}. There is no vm.warp on a live chain:`);
  await waitForChainTime(reader, expiry, {
    pollMs: 5_000,
    onTick: ({now, secondsLeft}) => out.line(`  chain time ${now} · ${secondsLeft}s to go`),
  });
  const expiredHead = await readHead(reader);
  out.line(`  chain time ${expiredHead.timestamp} · past ${expiry}. Anyone may now return the funds.`);
  out.line();

  // ── sweep it, from a key with no relationship to the hold ──────────────────
  out.lines(heading("Sweep it from a stranger's key", "·"));
  out.line();

  const hold = await readHoldSnapshot(reader, vault.value, opened.id);
  const verdict = checkReclaim({hold, now: expiredHead.timestamp});
  out.line(`mirror      ${verdict.allowed ? "allowed" : verdict.rule} — ${verdict.detail}`);

  const sim = await simulateReclaim(reader, {
    vault: vault.value,
    caller: sweeper.account.address,
    id: opened.id,
  });
  out.line(`eth_call    ${sim.ok ? "allowed" : sim.errorName}`);
  if (!sim.ok) {
    out.line(`FAIL — the contract refused to reclaim an expired hold: ${sim.message}`);
    return 1;
  }

  out.line(`sweeper     ${sweeper.account.address}`);
  out.line(`            not the payer (${hold.payer}),`);
  out.line(`            not the merchant (${hold.merchant}),`);
  out.line(`            and holds no mandate. It gains nothing but the gas bill.`);

  const sweep = await sendAndWait(reader, sweeper, {
    call: calls.reclaim(vault.value, {id: opened.id}),
    gas: GAS.capture,
    fees,
  });
  out.line(`tx          ${sweep.hash}`);
  out.line(`receipt     ${sweep.status} · ${sweep.gasUsed} gas · block ${sweep.blockNumber}`);
  out.line(`explorer    ${sweep.explorer}`);
  out.line();

  // ── verify ─────────────────────────────────────────────────────────────────
  const after = await readHoldSnapshot(reader, vault.value, opened.id);
  const payerAfter = await readTokenBalance(reader, TUSD8.address, payer.account.address);
  const sweeperBalance = await readTokenBalance(reader, TUSD8.address, sweeper.account.address);
  const solvency = await readSolvency(reader, vault.value);

  const stateOk = after.state === HoldState.Reclaimed;
  const payerWhole = payerAfter === payerBefore;

  out.lines(heading("Verdict"));
  out.line();
  out.lines(
    renderKeyValues([
      ["hold state", `${holdStateLabel(after.state)}${stateOk ? "" : " — expected Reclaimed"}`],
      [
        "payer tUSD8",
        `${labelTusd8(payerBefore)} before, ${labelTusd8(payerAfter)} after — ` +
          `${payerWhole ? "exactly whole again" : "NOT whole again"}`,
      ],
      ["sweeper tUSD8", `${labelTusd8(sweeperBalance)} — it never touches the money it releases`],
      [
        "solvency",
        `${labelTusd8(solvency.balance)} held vs ${labelTusd8(solvency.owed)} owed — ` +
          `${solvency.healthy ? "healthy" : "UNDER-COLLATERALISED"}`,
      ],
    ]),
  );
  out.line();

  const exitCode = stateOk && payerWhole && sweep.status === "success" && solvency.healthy ? 0 : 1;
  out.line(
    exitCode === 0
      ? `PASS — hold #${opened.id} expired, a stranger returned ${labelTusd8(amount)} to the payer, ` +
          `and the vault is still solvent.`
      : `FAIL — the sweep did not leave the payer whole.`,
  );
  out.line();

  if (saveDir !== undefined) {
    const run: ProofRun = {
      startedAt,
      finishedAt: isoNow(),
      chainId,
      vault: vault.value,
      mode: "execute",
      exitCode,
      rows: [
        {
          n: 1,
          scenario: `reclaim(${opened.id}) by a stranger after expiry`,
          outcome: exitCode === 0 ? "RECLAIMED" : "FAILED",
          errorName: null,
          hash: sweep.hash,
          gasUsed: sweep.gasUsed.toString(),
          blockNumber: sweep.blockNumber.toString(),
          explorer: sweep.explorer,
        },
      ],
    };
    const saved = saveProof(saveDir, run, out.text());
    console.log(`Wrote ${saved.tablePath}`);
    console.log(`Wrote ${saved.jsonPath}`);
  }

  return exitCode;
}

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

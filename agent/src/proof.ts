import {mkdirSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";

/**
 * Writing the run down.
 *
 * ## Why `proof/` is committed
 *
 * A demo URL dies. A hosted frontend gets a dead certificate, a Vercel project
 * gets paused, a testnet RPC goes down for the afternoon someone happens to be
 * judging. What survives all of that is a committed artifact that names the
 * transaction hashes, because the hashes stay checkable on the explorer long
 * after anything we host stops answering.
 *
 * So `--save proof/mandate/` writes two files:
 *
 *  - `table.txt` — **the exact stdout** of the run. Not a reconstruction: every
 *    line went through the recorder in `table.ts`, which prints and appends in
 *    the same call, so there is no second code path that could disagree with
 *    what the operator saw.
 *  - `run.json` — the same run as data, one object per scored row, so a script
 *    can assert on it. This is what makes the table testable rather than
 *    decorative.
 *
 * Both are overwritten each time, and a timestamped copy goes into
 * `runs/`, which is gitignored. One real run is committed; the history is
 * local. Committing every run would turn `git log` into a log of testnet
 * weather.
 */

/** One scored row, exactly as `run.json` records it. */
export type ProofRow = {
  n: number;
  scenario: string;
  outcome: string;
  /** The custom error the chain reverted with, or `null` for a successful row. */
  errorName: string | null;
  /** The transaction hash, or `null` when nothing was broadcast (dry run). */
  hash: string | null;
  gasUsed: string | null;
  blockNumber: string | null;
  explorer: string | null;
};

/** The whole run — context plus rows, so a row is interpretable on its own. */
export type ProofRun = {
  /** ISO 8601, UTC. */
  startedAt: string;
  finishedAt: string;
  chainId: number;
  vault: string;
  mode: "execute" | "dry-run";
  /** Non-zero means at least one row was LEAKED, BROKEN or MISLABELED. */
  exitCode: number;
  rows: ProofRow[];
};

export type SaveResult = {dir: string; tablePath: string; jsonPath: string; historyPath: string};

/**
 * Write `table.txt`, `run.json` and a timestamped copy under `runs/`.
 *
 * `bigint` cannot be JSON-serialised, so every number that could be one is a
 * decimal string in {@link ProofRow}. That is deliberate rather than
 * reluctant: a gas figure read back as a float is a gas figure that can be
 * wrong, and these files exist to be read back.
 */
export function saveProof(dir: string, run: ProofRun, stdout: string): SaveResult {
  const root = resolve(dir);
  const history = resolve(root, "runs");
  mkdirSync(history, {recursive: true});

  const stamp = run.finishedAt.replace(/[:.]/g, "-");
  const tablePath = resolve(root, "table.txt");
  const jsonPath = resolve(root, "run.json");
  const historyPath = resolve(history, `${stamp}.txt`);

  const json = `${JSON.stringify(run.rows, null, 2)}\n`;

  writeFileSync(tablePath, stdout, "utf8");
  writeFileSync(jsonPath, json, "utf8");
  writeFileSync(historyPath, stdout, "utf8");
  writeFileSync(resolve(history, `${stamp}.json`), `${JSON.stringify(run, null, 2)}\n`, "utf8");

  return {dir: root, tablePath, jsonPath, historyPath};
}

/** `2026-11-27T14:39:02Z` — second precision, UTC, sortable. */
export function isoNow(): string {
  return `${new Date().toISOString().slice(0, 19)}Z`;
}

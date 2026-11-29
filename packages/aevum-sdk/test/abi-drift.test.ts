import {existsSync, readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";
import {FIDUCIA_EVENT_NAMES, FIDUCIA_RELEASE_EVENT_NAMES} from "../src/events.js";
import {fiduciaAbi} from "../src/fiducia.js";

/**
 * The committed `fiduciaAbi` must match the compiled contract.
 *
 * `fiduciaAbi` is hand-formatted TypeScript rather than a JSON import, which is
 * the right call for consumers — no `resolveJsonModule`, no bundler that has to
 * understand JSON — but it does mean the literal can rot while the contract
 * moves. This test is the thing that stops that: it diffs the committed literal
 * against `contracts/out/PreAuthVault.sol/PreAuthVault.json` by canonical
 * signature, so a changed argument type fails just as loudly as a missing error.
 *
 * It skips (rather than fails) when the artifact is absent, so a fresh clone can
 * run `pnpm test` before `forge build`. CI builds the contracts first, so it
 * runs there.
 */

type AbiParamLike = {
  readonly name?: string;
  readonly type: string;
  readonly indexed?: boolean;
  readonly components?: readonly AbiParamLike[];
};

type AbiItemLike = {
  readonly type: string;
  readonly name?: string;
  readonly stateMutability?: string;
  readonly inputs?: readonly AbiParamLike[];
  readonly outputs?: readonly AbiParamLike[];
};

const ARTIFACT = new URL(
  "../../../contracts/out/PreAuthVault.sol/PreAuthVault.json",
  import.meta.url,
);

function paramList(params: readonly AbiParamLike[] | undefined): string {
  return (params ?? [])
    .map((p) => {
      const base =
        p.components === undefined
          ? p.type
          : p.type.replace(/^tuple/, `(${paramList(p.components)})`);
      return `${base} ${p.name ?? ""}${p.indexed === true ? " indexed" : ""}`;
    })
    .join(",");
}

/** `function authorize(address merchant,…)->(uint256 id) nonpayable` */
function canonical(item: AbiItemLike): string {
  const ins = paramList(item.inputs);
  const outs = paramList(item.outputs);
  return `${item.type} ${item.name ?? ""}(${ins})->(${outs}) ${item.stateMutability ?? ""}`.trim();
}

function canonicalSet(items: readonly AbiItemLike[], type: string): string[] {
  return items
    .filter((i) => i.type === type)
    .map(canonical)
    .sort();
}

function names(items: readonly AbiItemLike[], type: string): string[] {
  return items
    .filter((i) => i.type === type)
    .map((i) => i.name ?? "")
    .sort();
}

const present = existsSync(ARTIFACT);
const committed: readonly AbiItemLike[] = fiduciaAbi;
const compiled: readonly AbiItemLike[] = present
  ? (JSON.parse(readFileSync(ARTIFACT, "utf8")) as {abi: readonly AbiItemLike[]}).abi
  : [];

describe.skipIf(!present)("fiduciaAbi matches the compiled PreAuthVault artifact", () => {
  it("has the same error names — the ones humanizeTxError depends on", () => {
    expect(names(committed, "error")).toEqual(names(compiled, "error"));
  });

  it("has the same error signatures, so argument types cannot drift", () => {
    expect(canonicalSet(committed, "error")).toEqual(canonicalSet(compiled, "error"));
  });

  it("has the same function signatures", () => {
    expect(canonicalSet(committed, "function")).toEqual(canonicalSet(compiled, "function"));
  });

  it("has the same event signatures, including which arguments are indexed", () => {
    expect(canonicalSet(committed, "event")).toEqual(canonicalSet(compiled, "event"));
  });

  it("has the same constructor", () => {
    expect(canonicalSet(committed, "constructor")).toEqual(canonicalSet(compiled, "constructor"));
  });

  it("has nothing extra and nothing missing overall", () => {
    expect(committed.length).toBe(compiled.length);
  });
});

describe("fiduciaAbi shape", () => {
  it("declares every error, including the inherited OpenZeppelin ones", () => {
    const errors = names(committed, "error");
    expect(errors).toContain("SafeERC20FailedOperation");
    expect(errors).toContain("ReentrancyGuardReentrantCall");
    expect(errors).toContain("AgentMayNotClose");
    expect(errors).toHaveLength(24);
  });

  it("declares every mutation the SDK builds calldata for", () => {
    const fns = names(committed, "function");
    for (const fn of [
      "authorize",
      "increaseAuthorization",
      "capture",
      "captureAndClose",
      "void",
      "reclaim",
      "grantMandate",
      "revokeMandate",
    ]) {
      expect(fns).toContain(fn);
    }
  });

  it("declares every view the read helpers use", () => {
    const fns = names(committed, "function");
    for (const fn of [
      "getHold",
      "getMandate",
      "remaining",
      "mandateHeadroom",
      "nextHoldId",
      "stats",
      "solvency",
      "token",
      "totalHeld",
      "maxHoldDuration",
    ]) {
      expect(fns).toContain(fn);
    }
  });

  it("declares all eight events", () => {
    expect(names(committed, "event")).toEqual([
      "AuthorizationIncreased",
      "HoldAuthorized",
      "HoldCaptured",
      "HoldReclaimed",
      "HoldVoided",
      "MandateGranted",
      "MandateRevoked",
      "RemainderReleased",
    ]);
  });

  it("covers all three release paths — logs have to reconcile with stats()", () => {
    // `void` -> HoldVoided, `reclaim` -> HoldReclaimed, captureAndClose's
    // refund -> RemainderReleased. Decode only two and a "returned to payer"
    // total comes out short.
    for (const event of FIDUCIA_RELEASE_EVENT_NAMES) {
      expect(names(committed, "event")).toContain(event);
      expect(FIDUCIA_EVENT_NAMES).toContain(event);
    }
  });

  it("decodes every event the vault can emit", () => {
    expect([...FIDUCIA_EVENT_NAMES].sort()).toEqual(names(committed, "event"));
  });
});

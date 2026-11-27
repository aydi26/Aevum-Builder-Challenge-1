import {HoldState, formatExpiry, labelTusd8, type HoldStateValue, type Mandate} from "@aevum/sdk";
import type {Address} from "viem";

/**
 * The capture agent's rulebook. **Pure.** No network, no wallet, no clock.
 *
 * Two things live here, and they are deliberately in the same file because the
 * demo and the worker have to reason about the same rules:
 *
 *  1. {@link planWork} — the **deterministic planner**. Given a snapshot of the
 *     chain it returns the exact list of captures and sweeps it wants, every
 *     time, with no randomness, no wall clock of its own and no model in the
 *     loop. Feed it the same snapshot twice and you get the same plan twice,
 *     which is the property that makes the agent auditable: a reviewer can read
 *     the rule, read the snapshot, and know what the agent will do before it
 *     does it.
 *
 *  2. {@link checkCapture} / {@link checkVoid} / {@link checkReclaim} — an
 *     **advisory mirror** of the on-chain rules.
 *
 * ## The contract is the authority; this is a preview
 *
 * `PreAuthVault` decides. Everything in this file is a preview computed from a
 * snapshot that is already at least one block stale, and it cannot see token
 * balances, allowances or the vault's reentrancy state. A `{allowed: true}`
 * here is a prediction, never a guarantee, and nothing in the worker treats it
 * as one — every capture is simulated against the node and then sent, and the
 * receipt is the final word.
 *
 * **The two must agree.** The mirror returns the *name of the custom error the
 * contract would raise*, in the contract's own check order, so a disagreement
 * is mechanically detectable rather than a matter of opinion.
 * `pnpm demo:mandate` compares this mirror's prediction against what the node
 * actually reverts with, scenario by scenario, and exits non-zero on any
 * mismatch (the `MISLABELED` outcome). If the vault's check order ever changes
 * and this file is not updated with it, that demo fails. That is the point of
 * writing the mirror as named rules instead of prose.
 *
 * Order mirrored from `PreAuthVault._capture` and `_consumeMandate`:
 *
 *   1. hold is `Active`                   → `HoldNotActive`
 *   2. `block.timestamp < hold.expiry`    → `HoldExpired`
 *   3. `amount != 0`                      → `ZeroAmount`
 *   4. amount fits `uint128`              → `AmountTooLarge`
 *   5. not (agent && close)               → `AgentMayNotClose`
 *   6. mandate exists                     → `NotAuthorizedToCapture`
 *   7. mandate not revoked                → `MandateIsRevoked`
 *   8. `block.timestamp < mandate.expiry` → `MandateHasExpired`
 *   9. `amount <= perCaptureCap`          → `ExceedsPerCaptureCap`
 *  10. `spent + amount <= totalCap`       → `ExceedsTotalCap`
 *  11. `amount <= amount - captured`      → `CaptureExceedsRemaining`
 *
 * Step 11 is **last**, after every authority check. A stranger asking for more
 * than the remainder has to be told they may not capture, not told about an
 * amount that was never their business.
 */

/*//////////////////////////////////////////////////////////////
                            SNAPSHOTS
//////////////////////////////////////////////////////////////*/

/** One hold, as read off the chain. Every amount and timestamp is a `bigint`. */
export type HoldSnapshot = {
  id: bigint;
  payer: Address;
  merchant: Address;
  /** Total authorized, in tUSD8 base units (6 decimals). */
  amount: bigint;
  captured: bigint;
  state: HoldStateValue;
  /** Unix seconds. A capture must land strictly before this. */
  expiry: bigint;
};

/** A mandate plus the pair it belongs to, so a plan can name both sides. */
export type MandateSnapshot = Mandate & {merchant: Address; agent: Address};

/*//////////////////////////////////////////////////////////////
                          ADVISORY MIRROR
//////////////////////////////////////////////////////////////*/

/**
 * Every rule that can stop a capture, named exactly as the contract's custom
 * error. These strings are compared against decoded reverts, so they are an
 * interface, not labels — renaming one without renaming the Solidity error
 * breaks `pnpm demo:mandate` by design.
 */
export const CAPTURE_RULES = [
  "HoldNotActive",
  "HoldExpired",
  "ZeroAmount",
  "AmountTooLarge",
  "AgentMayNotClose",
  "NotAuthorizedToCapture",
  "MandateIsRevoked",
  "MandateHasExpired",
  "ExceedsPerCaptureCap",
  "ExceedsTotalCap",
  "CaptureExceedsRemaining",
] as const;

export type CaptureRule = (typeof CAPTURE_RULES)[number];

/** Rules reachable from `void`. */
export type VoidRule = "HoldNotActive" | "NotMerchant";

/** Rules reachable from `reclaim`. */
export type ReclaimRule = "HoldNotActive" | "HoldNotYetExpired";

/** Why an action is permitted — the authority it rests on, not just "yes". */
export type Authority = "merchant" | "mandate" | "permissionless";

/**
 * A verdict from the mirror, discriminated on `allowed`.
 *
 * `detail` is a finished sentence with the real numbers in it, because "over
 * the cap" is useless in a log and "0.10 tUSD8 is over the agent's 0.05 tUSD8
 * per-capture cap" is not.
 */
export type Verdict<Rule extends string> =
  | {allowed: true; authority: Authority; detail: string}
  | {allowed: false; rule: Rule; detail: string};

const UINT128_MAX = (1n << 128n) - 1n;

function allow<Rule extends string>(authority: Authority, detail: string): Verdict<Rule> {
  return {allowed: true, authority, detail};
}

function block<Rule extends string>(rule: Rule, detail: string): Verdict<Rule> {
  return {allowed: false, rule, detail};
}

function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** `amount - captured` while `Active`, else zero — what `remaining()` returns. */
export function remainingOf(hold: HoldSnapshot): bigint {
  if (hold.state !== HoldState.Active) return 0n;
  return hold.amount - hold.captured;
}

/**
 * What a mandate still allows in a single call: `min(perCaptureCap, totalCap -
 * spent)`, or zero if it is revoked, expired or exhausted.
 *
 * Mirrors `PreAuthVault.mandateHeadroom`, so the worker can plan without an
 * extra round trip and the demo can print the number the contract would.
 */
export function mandateHeadroomOf(mandate: MandateSnapshot | undefined, now: bigint): bigint {
  if (mandate === undefined || mandate.expiry === 0n) return 0n;
  if (mandate.revoked) return 0n;
  if (now >= mandate.expiry) return 0n;
  if (mandate.spent >= mandate.totalCap) return 0n;
  const left = mandate.totalCap - mandate.spent;
  return left < mandate.perCaptureCap ? left : mandate.perCaptureCap;
}

export type CheckCaptureInput = {
  hold: HoldSnapshot;
  /** Who would send the transaction. */
  caller: Address;
  /** The caller's mandate from `hold.merchant`, or `undefined` if it has none. */
  mandate: MandateSnapshot | undefined;
  /** Chain time, in unix seconds. Pass the head block's timestamp, not `Date.now()`. */
  now: bigint;
  amount: bigint;
  /** True for `captureAndClose`. */
  close: boolean;
};

/**
 * Predict what `capture` / `captureAndClose` would do, and name the rule.
 *
 * Returns the custom error the contract would raise, in the contract's check
 * order. See the file header for that order and for why it matters.
 */
export function checkCapture(input: CheckCaptureInput): Verdict<CaptureRule> {
  const {hold, caller, mandate, now, amount, close} = input;

  if (hold.state !== HoldState.Active) {
    return block("HoldNotActive", `Hold #${hold.id} is not Active (state ${hold.state}).`);
  }
  if (now >= hold.expiry) {
    return block(
      "HoldExpired",
      `Hold #${hold.id} expired on ${formatExpiry(hold.expiry)}; it can only go back to the payer now.`,
    );
  }
  if (amount === 0n) {
    return block("ZeroAmount", "A capture of zero is rejected rather than logged.");
  }
  if (amount > UINT128_MAX) {
    return block("AmountTooLarge", `${amount} does not fit uint128 — tUSD8 has 6 decimals, not 18.`);
  }

  const isAgent = !sameAddress(caller, hold.merchant);

  if (!isAgent) {
    const left = hold.amount - hold.captured;
    if (amount > left) {
      return block(
        "CaptureExceedsRemaining",
        `Only ${labelTusd8(left)} is left on hold #${hold.id}, but the capture asks for ${labelTusd8(amount)}.`,
      );
    }
    return allow(
      "merchant",
      `The caller is hold #${hold.id}'s merchant, so no mandate applies; ${labelTusd8(amount)} ` +
        `is within the ${labelTusd8(left)} remaining.`,
    );
  }

  if (close) {
    return block(
      "AgentMayNotClose",
      `Closing hold #${hold.id} would discard the merchant's remaining authorization, which is ` +
        `the merchant's decision. A mandated agent is capture-only.`,
    );
  }

  if (mandate === undefined || mandate.expiry === 0n) {
    return block(
      "NotAuthorizedToCapture",
      `${caller} is neither hold #${hold.id}'s merchant nor a mandated agent of it.`,
    );
  }
  if (mandate.revoked) {
    return block(
      "MandateIsRevoked",
      `The merchant revoked this mandate; revocation is immediate and a new mandate has to be granted.`,
    );
  }
  if (now >= mandate.expiry) {
    return block("MandateHasExpired", `This mandate expired on ${formatExpiry(mandate.expiry)}.`);
  }
  if (amount > mandate.perCaptureCap) {
    return block(
      "ExceedsPerCaptureCap",
      `${labelTusd8(amount)} is over the agent's ${labelTusd8(mandate.perCaptureCap)} per-capture cap.`,
    );
  }
  const wouldSpend = mandate.spent + amount;
  if (wouldSpend > mandate.totalCap) {
    return block(
      "ExceedsTotalCap",
      `This capture would take the agent to ${labelTusd8(wouldSpend)}, past its ` +
        `${labelTusd8(mandate.totalCap)} lifetime cap (${labelTusd8(mandate.spent)} already spent).`,
    );
  }

  const left = hold.amount - hold.captured;
  if (amount > left) {
    return block(
      "CaptureExceedsRemaining",
      `Only ${labelTusd8(left)} is left on hold #${hold.id}, but the capture asks for ${labelTusd8(amount)}.`,
    );
  }

  return allow(
    "mandate",
    `${labelTusd8(amount)} ≤ ${labelTusd8(mandate.perCaptureCap)} per-capture cap, ` +
      `≤ ${labelTusd8(mandate.totalCap - mandate.spent)} lifetime headroom, ` +
      `≤ ${labelTusd8(left)} remaining, mandate live until ${formatExpiry(mandate.expiry)}.`,
  );
}

/**
 * Predict `void`. Mirrors `PreAuthVault.void`: `Active`, then merchant-only.
 *
 * Deliberately **not** expiry-gated — void stays open after expiry because its
 * destination is the payer either way. And deliberately not mandate-aware: no
 * mandate, however generous, lets an agent void a hold.
 */
export function checkVoid(input: {hold: HoldSnapshot; caller: Address}): Verdict<VoidRule> {
  const {hold, caller} = input;
  if (hold.state !== HoldState.Active) {
    return block("HoldNotActive", `Hold #${hold.id} is not Active (state ${hold.state}).`);
  }
  if (!sameAddress(caller, hold.merchant)) {
    return block(
      "NotMerchant",
      `Only hold #${hold.id}'s merchant can void it. A capture mandate does not include void: ` +
        `an agent can move money to its merchant and nothing else.`,
    );
  }
  return allow("merchant", `The caller is hold #${hold.id}'s merchant.`);
}

/**
 * Predict `reclaim`. Mirrors `PreAuthVault.reclaim`: `Active`, then `now >=
 * expiry`. There is no caller check — reclaim is permissionless, and the funds
 * can only go to the recorded payer, so a keeper gains nothing but the gas bill.
 */
export function checkReclaim(input: {hold: HoldSnapshot; now: bigint}): Verdict<ReclaimRule> {
  const {hold, now} = input;
  if (hold.state !== HoldState.Active) {
    return block("HoldNotActive", `Hold #${hold.id} is not Active (state ${hold.state}).`);
  }
  if (now < hold.expiry) {
    return block(
      "HoldNotYetExpired",
      `Hold #${hold.id} does not expire until ${formatExpiry(hold.expiry)}.`,
    );
  }
  return allow(
    "permissionless",
    `Hold #${hold.id} expired on ${formatExpiry(hold.expiry)}; anyone may return ` +
      `${labelTusd8(hold.amount - hold.captured)} to ${hold.payer}.`,
  );
}

/*//////////////////////////////////////////////////////////////
                         DETERMINISTIC PLAN
//////////////////////////////////////////////////////////////*/

/**
 * The agent's policy knobs. Off-chain preferences only.
 *
 * None of these is a safety control — the safety controls are the mandate's
 * caps, its expiry and its revocation flag, and those are enforced by the
 * contract whatever this worker believes. These exist so the agent does not
 * waste gas on dust, and so an operator can run it tighter than its mandate
 * allows without re-granting.
 */
export type AgentPolicy = {
  /** Don't bother capturing less than this. Default 0.01 tUSD8. */
  minCapture: bigint;
  /**
   * Optional self-imposed ceiling per capture, on top of `perCaptureCap`.
   * `undefined` means "use the whole on-chain headroom".
   */
  maxCapture?: bigint;
};

/** 0.01 tUSD8 — one cent, the smallest capture worth a transaction. */
export const DEFAULT_POLICY: AgentPolicy = {minCapture: 10_000n};

/** Which limit actually set a capture's size. Printed, so it has to be exact. */
export type CaptureBound = "remaining" | "perCaptureCap" | "lifetimeHeadroom" | "policyMaxCapture";

/** One capture the agent intends to make. */
export type CaptureIntent = {
  holdId: bigint;
  merchant: Address;
  amount: bigint;
  /** The binding constraint — why this amount and not a larger one. */
  boundBy: CaptureBound;
  /** The mirror's reason for permitting it, with the numbers. */
  detail: string;
};

/** One expired hold the agent intends to unwind. */
export type SweepIntent = {
  holdId: bigint;
  payer: Address;
  returned: bigint;
  detail: string;
};

/** A hold the planner looked at and passed over, with the reason. */
export type SkipReason = {
  holdId: bigint;
  rule:
    | CaptureRule
    | "NoMandateForMerchant"
    | "BelowMinCapture"
    | "MandateExhausted"
    /** The operator asked for keeper mode, so captures were dropped. */
    | "SweepOnlyMode";
  detail: string;
};

export type Plan = {
  captures: CaptureIntent[];
  sweeps: SweepIntent[];
  skipped: SkipReason[];
  /** Lifetime headroom per merchant before the plan, and after it would run. */
  budget: {merchant: Address; before: bigint; after: bigint}[];
};

export type PlanInput = {
  /** Every hold the worker could see. Order is irrelevant; the planner sorts. */
  holds: readonly HoldSnapshot[];
  /** The agent's own address. */
  agent: Address;
  /** Current mandates, one per merchant that granted one. */
  mandates: readonly MandateSnapshot[];
  /** Chain time in unix seconds — the head block's timestamp. */
  now: bigint;
  policy?: AgentPolicy;
};

/**
 * Decide what to do, deterministically.
 *
 * Two rules, and that is the whole worker:
 *
 * **Capture** what the merchant is already owed, as far as the mandate allows:
 * for every `Active`, un-expired hold whose merchant has mandated this agent,
 * capture `min(remaining, perCaptureCap, totalCap - spent, policy.maxCapture)`.
 * Holds are visited in ascending id order and the lifetime budget is debited as
 * it goes, so two agents reading the same snapshot produce the same plan and an
 * operator can predict which hold runs out of budget.
 *
 * **Sweep** every `Active` hold that is past its expiry, whoever its merchant
 * is. `reclaim` is permissionless and pays only the recorded payer, so this
 * costs the agent gas and earns it nothing — which is exactly why it is safe to
 * run on everyone's behalf.
 *
 * Nothing else. The agent never opens a hold, never voids one, never closes
 * one, and never picks a destination; `PreAuthVault` would refuse all four.
 */
export function planWork(input: PlanInput): Plan {
  const {holds, agent, mandates, now} = input;
  const policy = input.policy ?? DEFAULT_POLICY;

  const byMerchant = new Map<string, MandateSnapshot>();
  for (const m of mandates) {
    if (sameAddress(m.agent, agent)) byMerchant.set(m.merchant.toLowerCase(), m);
  }

  // Simulated lifetime spend, so a plan with two captures against one mandate
  // cannot exceed totalCap even before the contract sees it.
  const spent = new Map<string, bigint>();
  for (const [key, m] of byMerchant) spent.set(key, m.spent);

  const captures: CaptureIntent[] = [];
  const sweeps: SweepIntent[] = [];
  const skipped: SkipReason[] = [];

  const ordered = [...holds].sort((a, b) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));

  for (const hold of ordered) {
    if (hold.state !== HoldState.Active) continue;

    // Expired first: an expired hold is never capturable, only returnable.
    if (now >= hold.expiry) {
      const verdict = checkReclaim({hold, now});
      if (verdict.allowed) {
        sweeps.push({
          holdId: hold.id,
          payer: hold.payer,
          returned: hold.amount - hold.captured,
          detail: verdict.detail,
        });
      }
      continue;
    }

    const key = hold.merchant.toLowerCase();
    const mandate = byMerchant.get(key);
    if (mandate === undefined) {
      skipped.push({
        holdId: hold.id,
        rule: "NoMandateForMerchant",
        detail: `${hold.merchant} has not mandated this agent, so the vault would revert NotAuthorizedToCapture.`,
      });
      continue;
    }

    const alreadySpent = spent.get(key) ?? mandate.spent;
    const live: MandateSnapshot = {...mandate, spent: alreadySpent};

    const headroom = mandateHeadroomOf(live, now);
    if (headroom === 0n) {
      const verdict = checkCapture({hold, caller: agent, mandate: live, now, amount: 1n, close: false});
      skipped.push({
        holdId: hold.id,
        rule: verdict.allowed ? "MandateExhausted" : verdict.rule,
        detail: verdict.allowed ? "The mandate has no headroom left." : verdict.detail,
      });
      continue;
    }

    const left = hold.amount - hold.captured;
    let amount = left < headroom ? left : headroom;
    let boundBy: CaptureBound =
      amount === left
        ? "remaining"
        : live.totalCap - alreadySpent < live.perCaptureCap
          ? "lifetimeHeadroom"
          : "perCaptureCap";

    const ceiling = policy.maxCapture;
    if (ceiling !== undefined && ceiling < amount) {
      amount = ceiling;
      boundBy = "policyMaxCapture";
    }

    if (amount < policy.minCapture) {
      skipped.push({
        holdId: hold.id,
        rule: "BelowMinCapture",
        detail:
          `Capturable right now is ${labelTusd8(amount)}, under the agent's ` +
          `${labelTusd8(policy.minCapture)} minimum — not worth a transaction.`,
      });
      continue;
    }

    // The mirror has the final say even on the planner's own arithmetic. If
    // these two ever disagree the plan is wrong, and it is better to skip the
    // hold with the rule named than to send a capture the contract will refuse.
    const verdict = checkCapture({hold, caller: agent, mandate: live, now, amount, close: false});
    if (!verdict.allowed) {
      skipped.push({holdId: hold.id, rule: verdict.rule, detail: verdict.detail});
      continue;
    }

    captures.push({holdId: hold.id, merchant: hold.merchant, amount, boundBy, detail: verdict.detail});
    spent.set(key, alreadySpent + amount);
  }

  const budget = [...byMerchant.values()].map((m) => {
    const key = m.merchant.toLowerCase();
    const after = spent.get(key) ?? m.spent;
    return {
      merchant: m.merchant,
      before: mandateHeadroomOf(m, now),
      after: mandateHeadroomOf({...m, spent: after}, now),
    };
  });

  return {captures, sweeps, skipped, budget};
}

/** Total tUSD8 a plan would move to merchants. For a one-line summary. */
export function planCaptureTotal(plan: Plan): bigint {
  return plan.captures.reduce((sum, c) => sum + c.amount, 0n);
}

/** Total tUSD8 a plan would return to payers. */
export function planSweepTotal(plan: Plan): bigint {
  return plan.sweeps.reduce((sum, s) => sum + s.returned, 0n);
}

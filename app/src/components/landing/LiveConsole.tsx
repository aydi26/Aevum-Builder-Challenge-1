"use client";

import type {ReactNode} from "react";

import {VAULT_ADDRESS, addressLink} from "@/lib/contracts";
import {useVaultOverview} from "@/lib/queries";

import {CountUpMoney, Reveal} from "../motion";
import {Shimmer} from "../ui";

/**
 * The proof, as a terminal window.
 *
 * Styled that way because that is what it is: the rows are the three values
 * `solvency()` returns, read by `eth_call` on page load with no wallet and no
 * funds, and the command that returns them is printed underneath. If the vault
 * ever held less than it owed, this page would say so, in public, to whoever
 * opened it.
 *
 * Deliberately not the usual decorative product mock-up in this slot. A
 * screenshot of numbers is something we chose; this is something the chain
 * says.
 */
export function LiveConsole() {
  const {data, isPending} = useVaultOverview();
  const healthy = data?.solvency.healthy;

  /**
   * A failed read is not a verdict.
   *
   * This guarded only on `isPending`, and react-query leaves `pending` the
   * moment a query *errors* — so an unreachable RPC gave `data === undefined`,
   * `healthy === undefined`, and the falsy branch rendered
   * **UNDER-COLLATERALISED** in red next to four empty placeholders. The page
   * was announcing that someone's escrow was broken on the strength of our own
   * network call failing, which is the single worst thing it could say and the
   * exact opposite of what this panel is for. `VaultOverview` had the guard
   * right; this copy of it did not.
   */
  const readable = healthy !== undefined;

  return (
    <Reveal as="section">
      <div className="mx-auto min-w-0 max-w-2xl">
        <p className="mb-6 text-center font-mono text-xs tracking-[0.18em] text-ink-soft uppercase">
          Read off the chain, right now
        </p>

        <div className="overflow-hidden rounded-xl border border-line bg-surface-raised/80 shadow-xl shadow-brand/5 backdrop-blur-sm">
          <div className="flex items-center gap-1.5 border-b border-line px-4 py-2.5">
            <span className="size-2.5 rounded-full bg-bad/50" />
            <span className="size-2.5 rounded-full bg-warn/50" />
            <span className="size-2.5 rounded-full bg-ok/50" />
            <span className="ml-3 truncate font-mono text-xs text-ink-soft">
              PreAuthVault · solvency()
            </span>
            {isPending ? (
              <Shimmer className="ml-auto h-5 w-16" />
            ) : readable ? (
              /* Explicit foregrounds rather than `text-ok`/`text-bad`: at 12px
                 those tokens measure 3.6–4.4:1 on their own tinted
                 backgrounds, and the string announcing that the vault is
                 broken must not be the least readable text on the page. */
              <span
                className={`ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  healthy
                    ? "bg-ok/10 text-[oklch(0.42_0.13_150)] dark:text-[oklch(0.78_0.15_150)]"
                    : "bg-bad/10 text-[oklch(0.45_0.19_25)] dark:text-[oklch(0.78_0.14_25)]"
                }`}
              >
                <span className="size-1.5 rounded-full bg-current" />
                {healthy ? "solvent" : "UNDER-COLLATERALISED"}
              </span>
            ) : (
              /* Neutral on purpose. "We could not read it" is a statement
                 about us, not about the vault, and it must not borrow the
                 colour of either verdict. */
              <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full bg-line/60 px-2.5 py-0.5 text-xs font-medium text-ink-soft">
                <span className="size-1.5 rounded-full bg-current" />
                could not read
              </span>
            )}
          </div>

          <dl className="space-y-2.5 p-5 font-mono text-sm">
            <Row label="the vault holds">
              {data ? (
                <CountUpMoney units={data.solvency.balance} className="font-semibold" />
              ) : (
                <Shimmer className="h-5 w-24" />
              )}
            </Row>
            <Row label="and owes">
              {data ? <CountUpMoney units={data.solvency.owed} /> : <Shimmer className="h-5 w-24" />}
            </Row>
            <Row label="holds opened">
              {data ? (
                <span className="tabular">{data.stats.holdsOpened.toString()}</span>
              ) : (
                <Shimmer className="h-5 w-10" />
              )}
            </Row>
            <Row label="captured by agents">
              {data ? (
                <CountUpMoney units={data.stats.totalAgentCaptured} />
              ) : (
                <Shimmer className="h-5 w-16" />
              )}
            </Row>

            <div className="h-px bg-line" />

            {readable || isPending ? (
              <p className="text-xs leading-relaxed text-ink-soft">
                <span className="font-medium text-ink">balance ≥ owed, in every block.</span> The
                vault never lends out what it holds, so for this one the two are always equal.
              </p>
            ) : (
              /* Without this the rows shimmer forever and the reader is left
                 to guess. Naming our own failure is also the honest move: the
                 numbers above are missing because we could not fetch them,
                 not because the vault has nothing to report. */
              <p className="text-xs leading-relaxed text-ink-soft">
                <span className="font-medium text-ink">This panel could not reach the chain.</span>{" "}
                The figures above are missing because the read failed, not because the vault is
                empty or broken — the command below answers the same question without this page.
              </p>
            )}
          </dl>
        </div>

        {VAULT_ADDRESS ? (
          <p className="mt-3 text-center text-xs text-ink-soft">
            It needs no key:{" "}
            {/* Wraps rather than scrolls, matching `ui.tsx`: a scroll container
                holding nothing focusable is unreachable by keyboard in Firefox
                and Safari, so the tail of the address would be unreadable. */}
            <code className="font-mono break-all">
              cast call {VAULT_ADDRESS} &apos;solvency()(uint256,uint256,bool)&apos;
            </code>{" "}
            <a
              href={addressLink(VAULT_ADDRESS)}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-dotted underline-offset-2 transition hover:text-brand"
            >
              verified source ↗
            </a>
          </p>
        ) : null}
      </div>
    </Reveal>
  );
}

function Row({label, children}: {label: string; children: ReactNode}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="shrink-0 text-ink-soft">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

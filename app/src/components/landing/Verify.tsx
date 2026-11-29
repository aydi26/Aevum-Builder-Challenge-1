"use client";

import Link from "next/link";

import {TOKEN_ADDRESS, VAULT_ADDRESS, addressLink, tokenLink} from "@/lib/contracts";

import {Reveal} from "../motion";

/**
 * The "don't take our word for it" strip.
 *
 * This slot usually holds a row of chain and library logos. Logos assert that
 * serious things are involved; none of them is checkable, and a reviewer with
 * five minutes gains nothing from them. These four links are each one click
 * from something that can contradict us — the verified source, the token's own
 * decimals, the live hold table, and the machine-readable contract reference —
 * which is the same slot doing more useful work.
 */
export function Verify() {
  return (
    <Reveal as="section" className="py-8">
      <p className="mb-7 text-center text-xs tracking-widest text-ink-soft uppercase">
        Don&apos;t take our word for it
      </p>
      <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-5">
        {VAULT_ADDRESS ? (
          <Item href={addressLink(VAULT_ADDRESS)} external label="Verified source">
            every line, on the explorer
          </Item>
        ) : null}
        <Item href={tokenLink(TOKEN_ADDRESS)} external label="tUSD8">
          read its 6 decimals yourself
        </Item>
        <Item href="/holds" label="Live holds">
          no wallet, no funds needed
        </Item>
        {/* The vault's own transaction list, not ours. Deliberately not a link
            to `llms.txt`: that file is in the repository, which this app does
            not serve, and a 404 in the "check us" strip would be the worst
            possible dead link. */}
        {VAULT_ADDRESS ? (
          <Item href={`${addressLink(VAULT_ADDRESS)}?tab=txs`} external label="Every transaction">
            captures and voids, as mined
          </Item>
        ) : null}
      </div>
    </Reveal>
  );
}

function Item({
  href,
  label,
  children,
  external = false,
}: {
  href: string;
  label: string;
  children: string;
  external?: boolean;
}) {
  const inner = (
    <>
      <span className="font-semibold">
        {label}
        {external ? " ↗" : ""}
      </span>
      <span className="mt-0.5 block text-xs text-ink-soft">{children}</span>
    </>
  );

  // `next/link` for in-app routes so navigation stays client-side; a plain
  // anchor for anything leaving the app, including `llms.txt`, which is a
  // static file rather than a route.
  return external ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-center text-sm transition hover:text-brand"
    >
      {inner}
    </a>
  ) : (
    <Link href={href} className="text-center text-sm transition hover:text-brand">
      {inner}
    </Link>
  );
}

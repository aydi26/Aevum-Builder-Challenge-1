/**
 * Build-time environment contract for the Fiducia frontend.
 *
 * WHY THIS EXISTS
 * ---------------
 * A Next.js deploy fails in two interesting ways. The boring one is a missing
 * variable: you notice immediately. The expensive one is a *present but wrong*
 * variable — a preview pointing at the wrong chain id, or a vault address of
 * `0x000…0`. Those build green, deploy green, and then silently take money
 * nowhere. So this module validates **format, not just presence**, and it runs
 * from `next.config.ts` so a bad value fails `next build` with a non-zero exit
 * instead of shipping.
 *
 * WHY EVERY VARIABLE IS READ AS A FULL LITERAL
 * --------------------------------------------
 * Next.js inlines `NEXT_PUBLIC_*` at build time by **static text
 * substitution**, and only when the reference is the complete literal
 * `process.env.NEXT_PUBLIC_FOO`. A dynamic read — `process.env[name]` — is
 * never inlined and evaluates to `undefined` in the browser.
 *
 * Therefore: DO NOT refactor the `raw` object below into a loop over a list of
 * names. A loop would break twice over — the values would stop being inlined
 * into the client bundle, *and* the validator would start checking
 * `undefined` instead of the real value, so it would pass while the app was
 * broken. The repetition is the feature.
 *
 * NO IMPORTS, DELIBERATELY
 * ------------------------
 * `next.config.ts` loads this before anything else is resolved. Keeping the
 * dependency graph empty means this guard can never itself be the reason a
 * build fails. The expected values duplicated below are the chain facts
 * recorded in `docs/AEVUM.md`; `@aevum/sdk` (`AEVUM_CHAIN_ID`, `TUSD8`)
 * remains the single source of truth for *application* code — these literals
 * exist only to assert that the deploy agrees with it.
 */

/** Aevum testnet. Verified live; see `pnpm check:network`. */
const EXPECTED_CHAIN_ID = "44005";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * WHICH VARIABLES MAY BE MISSING, AND WHY — read before "tightening" this.
 *
 * `NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS` and
 * `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` are **required only in production**:
 *
 *   - The vault is not deployed yet. Making it unconditionally required would
 *     fail `next build` for every developer and every preview until the
 *     deploy script has run, which blocks the whole team to catch a mistake
 *     that only matters in production.
 *   - WalletConnect's project id only enables the QR modal. Injected wallets
 *     (MetaMask) connect without it, so local work and previews are fine with
 *     it empty.
 *
 * The four network variables are also tolerated when absent outside
 * production, because `src/lib/wagmi.ts` already falls back to the verified
 * constants in `@aevum/sdk` — a bare `git clone && pnpm build` with no `.env`
 * must keep working. Absent is a warning; *wrong* is always a hard failure.
 *
 * In production nothing is implicit: every variable must be set explicitly, so
 * the live deploy's configuration is visible in the Vercel dashboard rather
 * than inherited from a compiled-in default.
 */
const isProduction = process.env.VERCEL_ENV === "production";

/**
 * Every variable, read as a full literal. See the note above before editing.
 */
const raw = {
  NEXT_PUBLIC_AEVUM_CHAIN_ID: process.env.NEXT_PUBLIC_AEVUM_CHAIN_ID,
  NEXT_PUBLIC_AEVUM_RPC_URL: process.env.NEXT_PUBLIC_AEVUM_RPC_URL,
  NEXT_PUBLIC_AEVUM_EXPLORER_URL: process.env.NEXT_PUBLIC_AEVUM_EXPLORER_URL,
  NEXT_PUBLIC_TUSD8_ADDRESS: process.env.NEXT_PUBLIC_TUSD8_ADDRESS,
  NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS: process.env.NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS,
  NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
} as const;

type VarName = keyof typeof raw;

/** A format rule plus the sentence a human needs in order to fix it. */
type Rule = {
  /** `true` when the value is acceptable. Only ever called on a non-empty string. */
  readonly check: (value: string) => boolean;
  /** Plain language, not a regex. This text is what lands in the build log. */
  readonly expected: string;
  /** Why a wrong value here is dangerous — justifies failing the build. */
  readonly stakes: string;
  /** Outside production, may this be absent? */
  readonly optionalOutsideProduction: boolean;
};

const isAddress = (value: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(value);

const isDeployedAddress = (value: string): boolean =>
  isAddress(value) && value.toLowerCase() !== ZERO_ADDRESS;

const isHttpsUrl = (value: string): boolean => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

const RULES: Readonly<Record<VarName, Rule>> = {
  NEXT_PUBLIC_AEVUM_CHAIN_ID: {
    check: (value) => value === EXPECTED_CHAIN_ID,
    expected: `exactly "${EXPECTED_CHAIN_ID}" (Aevum testnet)`,
    stakes: "any other id makes the app ask wallets to switch to a chain where no Fiducia vault exists",
    optionalOutsideProduction: true,
  },
  NEXT_PUBLIC_AEVUM_RPC_URL: {
    check: isHttpsUrl,
    expected: 'an https:// URL, e.g. "https://rpc-test.qday.info"',
    stakes: "a bad RPC URL shows every balance as blank and every send as a timeout",
    optionalOutsideProduction: true,
  },
  NEXT_PUBLIC_AEVUM_EXPLORER_URL: {
    check: isHttpsUrl,
    expected: 'an https:// URL, e.g. "https://explorer-test.qday.info"',
    stakes: "explorer links are the on-chain proof judges click; a wrong host 404s all of them",
    optionalOutsideProduction: true,
  },
  NEXT_PUBLIC_TUSD8_ADDRESS: {
    check: isDeployedAddress,
    expected: 'a 20-byte address, e.g. "0x456569838f1d43009A91ebA4263147Afd7233483"',
    stakes: "the wrong token address approves and escrows something that is not tUSD8",
    optionalOutsideProduction: true,
  },
  NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS: {
    check: isDeployedAddress,
    expected: "a 20-byte address, not the zero address (set it from the Deploy.s.sol output)",
    stakes: "a zero or wrong vault address sends holds into a contract that cannot release them",
    optionalOutsideProduction: true,
  },
  NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: {
    check: (value) => /^[0-9a-f]{32}$/i.test(value),
    expected: "32 hexadecimal characters, from https://cloud.reown.com",
    stakes: "a malformed id breaks the WalletConnect QR modal with an opaque relay error",
    optionalOutsideProduction: true,
  },
};

export type EnvProblem = {readonly name: VarName; readonly message: string};

export type EnvReport = {
  /** Values that are set but unusable. Non-empty => the build must fail. */
  readonly problems: readonly EnvProblem[];
  /** Values absent in a context where that is survivable but worth saying. */
  readonly warnings: readonly string[];
};

/**
 * Inspect the environment without throwing. Used by `assertEnv()` and by the
 * `/api/health` route, which reports `degraded` rather than dying.
 */
export function inspectEnv(): EnvReport {
  const problems: EnvProblem[] = [];
  const warnings: string[] = [];

  for (const name of Object.keys(RULES) as VarName[]) {
    const rule = RULES[name];
    const value = raw[name]?.trim() ?? "";

    if (value === "") {
      if (isProduction || !rule.optionalOutsideProduction) {
        problems.push({
          name,
          message: `not set — expected ${rule.expected}\n     why it matters: ${rule.stakes}`,
        });
      } else {
        warnings.push(`${name} is not set (tolerated outside production; expected ${rule.expected})`);
      }
      continue;
    }

    if (!rule.check(value)) {
      problems.push({
        name,
        message: `got "${value}" — expected ${rule.expected}\n     why it matters: ${rule.stakes}`,
      });
    }
  }

  return {problems, warnings};
}

/**
 * Fail the build, loudly and all at once.
 *
 * Aggregated on purpose: fixing one variable per build cycle is the worst way
 * to configure a deploy, so every problem is named in a single error.
 */
export function assertEnv(): void {
  const {problems, warnings} = inspectEnv();

  for (const warning of warnings) {
    console.warn(`[env] warning: ${warning}`);
  }

  if (problems.length === 0) return;

  const context = isProduction
    ? "production deploy (VERCEL_ENV=production): every variable must be set explicitly"
    : "non-production build";

  const lines = [
    "",
    `Invalid environment configuration — ${problems.length} problem${problems.length === 1 ? "" : "s"} in this ${context}.`,
    "",
    ...problems.map((problem, index) => `  ${index + 1}. ${problem.name}: ${problem.message}`),
    "",
    "  Fix: set these in app/.env.local for local work, or in the Vercel project's",
    "  Environment Variables for a deploy. The template with verified values is",
    "  .env.example at the repository root; see docs/DEPLOY-VERCEL.md.",
    "",
  ];

  throw new Error(lines.join("\n"));
}

const orNull = (value: string | undefined): string | null => value?.trim() || null;

/**
 * The validated view the app reads from. `null` means "absent and tolerated".
 *
 * No defaults are substituted here on purpose: the fallbacks belong to
 * `@aevum/sdk` (`AEVUM_CHAIN_ID`, `AEVUM_RPC_URL`, `TUSD8`), which is the one
 * source of truth for chain and token constants. Callers that need a value
 * write `env.rpcUrl ?? AEVUM_RPC_URL`, so a `null` is always visibly handled
 * rather than quietly papered over in two places.
 */
export const env = {
  chainId: orNull(raw.NEXT_PUBLIC_AEVUM_CHAIN_ID),
  rpcUrl: orNull(raw.NEXT_PUBLIC_AEVUM_RPC_URL),
  explorerUrl: orNull(raw.NEXT_PUBLIC_AEVUM_EXPLORER_URL),
  tusd8Address: orNull(raw.NEXT_PUBLIC_TUSD8_ADDRESS),
  /** `null` until `Deploy.s.sol` has run and the address is wired in. */
  vaultAddress: orNull(raw.NEXT_PUBLIC_PREAUTH_VAULT_ADDRESS),
  walletConnectProjectId: orNull(raw.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID),
  isProduction,
} as const;

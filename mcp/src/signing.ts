import {AEVUM_CHAIN_ID, AEVUM_RPC_URL, aevumTestnet, createAevumWalletClient} from "@aevum/sdk";
import type {Address, Hash, Hex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {createScrubber, noopScrubber, type Scrubber} from "./scrub.js";

/**
 * Autonomous signing — opt-in, closure-held, chain-pinned.
 *
 * The server is read-only by default. The build tools return unsigned
 * EIP-1559 transactions for the caller's own wallet, which is the right
 * default for a payment contract exposed to a model: the authority to move
 * money stays with whoever holds the key, and the agent only ever gets
 * calldata.
 *
 * Setting `FIDUCIA_PRIVATE_KEY` turns on autonomous signing, under four
 * controls that are the point of this module:
 *
 *  1. **The key leaves the environment.** It is read once and
 *     `delete process.env.FIDUCIA_PRIVATE_KEY` runs immediately, so nothing
 *     this process spawns inherits it.
 *  2. **It lives in a closure.** No object a tool handler can reach holds it,
 *     so no tool response can serialise it even by accident.
 *  3. **Everything out is scrubbed.** Every response and every error message
 *     passes through {@link Scrubber} first.
 *  4. **The chain is asserted against the live node before the first
 *     signature**, and a mismatch hard-disables the signer for the rest of the
 *     process. A signer that silently works against the wrong chain is the
 *     exact failure this guard exists for.
 *
 * The status is echoed in `fiducia_health` and `fiducia_stats` so a calling agent
 * can read its own authority instead of guessing at it.
 */

/** Env var that opts a process in to autonomous signing. Testnet keys only. */
export const PRIVATE_KEY_ENV = "FIDUCIA_PRIVATE_KEY";

/** The exact line echoed when no key was supplied. */
export const SIGNING_OFF_DETAIL = "off (default): build tools return unsigned transactions";

const PRIVATE_KEY_PATTERN = /^0x[0-9a-fA-F]{64}$/;

export type SigningStatus = {
  mode: "off" | "on";
  /** One line, safe to show a user, echoed verbatim by the tools. */
  detail: string;
  /** The signer's public address. Present only while signing is on. */
  address?: Address;
};

/** A transaction the server may sign. Always addressed to the vault. */
export type SignableCall = {
  to: Address;
  data: Hex;
  value?: bigint;
  gas?: bigint;
};

/** The slice of a wallet the gate uses. Injectable so tests never need a key. */
export type SignerWallet = {
  address: Address;
  sendTransaction(call: Required<Pick<SignableCall, "to" | "data" | "value">> & {gas?: bigint}): Promise<Hash>;
};

export type WalletFactory = (privateKey: Hex, rpcUrl: string) => SignerWallet;

/** Raised when a signing request is refused. The message is user-facing. */
export class FiduciaSigningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FiduciaSigningError";
  }
}

/**
 * What a tool handler is allowed to know about signing.
 *
 * Note what is absent: there is no key, no account object and no wallet
 * client. A handler can ask for the status, scrub a value, or ask for a
 * transaction to be sent — nothing else.
 */
export type SigningGate = {
  status(): SigningStatus;
  /** True while a key is loaded and the chain guard has not disabled it. */
  enabled(): boolean;
  scrub: Scrubber;
  /** Sign and broadcast. Asserts the chain id first. Throws if signing is off. */
  send(call: SignableCall): Promise<Hash>;
  /**
   * Feed in a chain id already read from the node, so `fiducia_health` applies
   * the guard before any signature is ever attempted.
   */
  observeChainId(chainId: number): void;
};

export type CreateSigningOptions = {
  /** Omit, or pass undefined, for a read-only server. */
  privateKey?: string | undefined;
  rpcUrl?: string;
  /** Reads the chain id off the live node. */
  getChainId: () => Promise<number>;
  /** Only transactions to this address will be signed. */
  allowedTo?: Address;
  /** Diagnostics. Must write to stderr — stdout is the JSON-RPC channel. */
  log?: (message: string) => void;
  /** Injection seam for tests. Defaults to a real viem wallet client. */
  walletFactory?: WalletFactory;
};

const defaultWalletFactory: WalletFactory = (privateKey, rpcUrl) => {
  const wallet = createAevumWalletClient(privateKey, rpcUrl);
  return {
    address: wallet.account.address,
    sendTransaction: (call) =>
      wallet.sendTransaction({
        account: wallet.account,
        chain: aevumTestnet,
        to: call.to,
        data: call.data,
        value: call.value,
        ...(call.gas === undefined ? {} : {gas: call.gas}),
      }),
  };
};

/**
 * Read the key out of the environment **and remove it**, so no child process
 * inherits it. Returns `undefined` when the variable is unset or blank.
 */
export function takePrivateKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env[PRIVATE_KEY_ENV];
  delete env[PRIVATE_KEY_ENV];
  const trimmed = raw?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/**
 * Build the signing gate.
 *
 * `privateKey`, `account` and the wallet client are captured here and never
 * referenced from the returned object's properties.
 */
export function createSigning(options: CreateSigningOptions): SigningGate {
  const rpcUrl = options.rpcUrl ?? AEVUM_RPC_URL;
  const log = options.log ?? (() => {});
  const walletFactory = options.walletFactory ?? defaultWalletFactory;

  // ── closure-private state; nothing below is reachable from the gate ──
  let secret: Hex | undefined;
  let wallet: SignerWallet | undefined;
  let address: Address | undefined;
  let disabledDetail: string | undefined;
  let chainVerified = false;

  const scrub: Scrubber = options.privateKey ? createScrubber([options.privateKey]) : noopScrubber;

  if (options.privateKey !== undefined) {
    const candidate = options.privateKey.trim();
    const normalised = (candidate.startsWith("0x") ? candidate : `0x${candidate}`) as Hex;
    if (!PRIVATE_KEY_PATTERN.test(normalised)) {
      disabledDetail =
        `off (hard-disabled): ${PRIVATE_KEY_ENV} is not a 32-byte hex private key, so ` +
        `autonomous signing stayed off. Build tools still return unsigned transactions.`;
      log(`[fiducia-mcp] ${disabledDetail}`);
    } else {
      try {
        secret = normalised;
        address = privateKeyToAccount(normalised).address;
        wallet = walletFactory(normalised, rpcUrl);
        log(`[fiducia-mcp] autonomous signing enabled for ${address} (chain check pending)`);
      } catch {
        secret = undefined;
        wallet = undefined;
        address = undefined;
        disabledDetail =
          `off (hard-disabled): ${PRIVATE_KEY_ENV} could not be loaded as a signing key, so ` +
          `autonomous signing stayed off. Build tools still return unsigned transactions.`;
        log(`[fiducia-mcp] ${disabledDetail}`);
      }
    }
  }

  function hardDisable(detail: string): void {
    secret = undefined;
    wallet = undefined;
    address = undefined;
    disabledDetail = detail;
    log(`[fiducia-mcp] ${detail}`);
  }

  function wrongChainDetail(chainId: number): string {
    return (
      `off (hard-disabled by the chain-id guard): the RPC at ${rpcUrl} reports chain ` +
      `${chainId}, not Aevum testnet ${AEVUM_CHAIN_ID}. Signing is switched off for the rest ` +
      `of this process rather than risk a signature against the wrong chain. Build tools ` +
      `still return unsigned transactions.`
    );
  }

  function observeChainId(chainId: number): void {
    if (chainId === AEVUM_CHAIN_ID) {
      if (wallet !== undefined) chainVerified = true;
      return;
    }
    if (wallet !== undefined || secret !== undefined) hardDisable(wrongChainDetail(chainId));
  }

  async function assertChain(): Promise<void> {
    if (chainVerified) return;
    // A network failure is not a mismatch: it must not disable the signer, and
    // it must not be mistaken for a verified chain either.
    const chainId = await options.getChainId();
    if (chainId !== AEVUM_CHAIN_ID) {
      hardDisable(wrongChainDetail(chainId));
      throw new FiduciaSigningError(
        `Refusing to sign: ${rpcUrl} reports chain ${chainId}, not Aevum testnet ` +
          `${AEVUM_CHAIN_ID}. Autonomous signing is now disabled for this process. The ` +
          `unsigned transaction from the matching fiducia_build_* tool is still valid for ` +
          `chain ${AEVUM_CHAIN_ID}.`,
      );
    }
    chainVerified = true;
    log(`[fiducia-mcp] chain-id guard passed: ${AEVUM_CHAIN_ID}`);
  }

  return {
    status(): SigningStatus {
      if (address !== undefined && secret !== undefined) {
        return {mode: "on", detail: `on for ${address} (testnet only)`, address};
      }
      return {mode: "off", detail: disabledDetail ?? SIGNING_OFF_DETAIL};
    },

    enabled(): boolean {
      return secret !== undefined && wallet !== undefined;
    },

    scrub,

    observeChainId,

    async send(call: SignableCall): Promise<Hash> {
      const current = wallet;
      if (current === undefined || secret === undefined) {
        throw new FiduciaSigningError(
          `Autonomous signing is ${disabledDetail ?? SIGNING_OFF_DETAIL}. Nothing was sent. ` +
            `Use the matching fiducia_build_* tool, sign the transaction it returns with your ` +
            `own wallet, then broadcast it with fiducia_submit. To let this server sign, set ` +
            `${PRIVATE_KEY_ENV} to a funded Aevum **testnet** key and restart it.`,
        );
      }
      if (options.allowedTo !== undefined && call.to.toLowerCase() !== options.allowedTo.toLowerCase()) {
        throw new FiduciaSigningError(
          `Refusing to sign: this server only signs transactions addressed to the Fiducia vault ` +
            `at ${options.allowedTo}, and that one is addressed to ${call.to}. That bound is ` +
            `what keeps the signing key's blast radius equal to the vault's own rules.`,
        );
      }
      if (call.value !== undefined && call.value !== 0n) {
        throw new FiduciaSigningError(
          `Refusing to sign: the vault is not payable, so a transaction carrying ${call.value} ` +
            `wei of tQDAY would revert. Fiducia moves tUSD8 with transferFrom, never native value.`,
        );
      }
      await assertChain();
      return current.sendTransaction({
        to: call.to,
        data: call.data,
        value: 0n,
        ...(call.gas === undefined ? {} : {gas: call.gas}),
      });
    },
  };
}

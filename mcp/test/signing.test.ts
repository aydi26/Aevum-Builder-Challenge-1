import {describe, expect, it} from "vitest";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import type {Hash} from "viem";
import {
  PRIVATE_KEY_ENV,
  SIGNING_OFF_DETAIL,
  createSigning,
  takePrivateKeyFromEnv,
} from "../src/signing.js";
import {REDACTED} from "../src/scrub.js";
import {
  MERCHANT,
  VAULT,
  call,
  connectedServer,
  failingClient,
  payload,
  recordingWallet,
  stubClient,
} from "./harness.js";

const HASH = "0x1111111111111111111111111111111111111111111111111111111111111111" as Hash;

function gate(opts: {chainId?: number; getChainId?: () => Promise<number>} = {}) {
  const key = generatePrivateKey();
  const address = privateKeyToAccount(key).address;
  const wallet = recordingWallet(address, HASH);
  const signing = createSigning({
    privateKey: key,
    allowedTo: VAULT,
    walletFactory: () => wallet,
    getChainId: opts.getChainId ?? (async () => opts.chainId ?? 44005),
  });
  return {key, address, wallet, signing};
}

describe("signing is off by default", () => {
  it("reports the documented off status and refuses to send", async () => {
    const signing = createSigning({getChainId: async () => 44005, allowedTo: VAULT});
    expect(signing.enabled()).toBe(false);
    expect(signing.status().mode).toBe("off");
    expect(signing.status().detail).toBe(SIGNING_OFF_DETAIL);
    expect(signing.status().address).toBeUndefined();
    await expect(signing.send({to: VAULT, data: "0xdeadbeef"})).rejects.toThrow(
      /Autonomous signing is off \(default\)/,
    );
  });
});

describe("the chain-id guard", () => {
  it("lets a signature through on chain 44005", async () => {
    const {address, wallet, signing} = gate({chainId: 44005});

    expect(signing.enabled()).toBe(true);
    expect(signing.status().detail).toBe(`on for ${address} (testnet only)`);
    await expect(signing.send({to: VAULT, data: "0xdeadbeef"})).resolves.toBe(HASH);
    expect(wallet.sent).toHaveLength(1);
    expect(wallet.sent[0]?.value).toBe(0n);
  });

  it("hard-disables the signer when the node reports a different chain", async () => {
    const {wallet, signing} = gate({chainId: 1});

    expect(signing.enabled()).toBe(true);

    await expect(signing.send({to: VAULT, data: "0xdeadbeef"})).rejects.toThrow(
      /reports chain 1, not Aevum testnet 44005/,
    );

    // Nothing was signed, and signing stays off for the rest of the process.
    expect(wallet.sent).toHaveLength(0);
    expect(signing.enabled()).toBe(false);
    expect(signing.status().mode).toBe("off");
    expect(signing.status().detail).toMatch(/hard-disabled by the chain-id guard/);
    expect(signing.status().address).toBeUndefined();

    await expect(signing.send({to: VAULT, data: "0xdeadbeef"})).rejects.toThrow(
      /hard-disabled by the chain-id guard/,
    );
    expect(wallet.sent).toHaveLength(0);
  });

  it("disables the signer from an observed chain id, before any send", async () => {
    // getChainId would pass; the observation from fiducia_health must still win.
    const {wallet, signing} = gate({chainId: 44005});

    signing.observeChainId(11_155_111);
    expect(signing.enabled()).toBe(false);
    expect(signing.status().detail).toMatch(/reports chain 11155111/);
    await expect(signing.send({to: VAULT, data: "0xdeadbeef"})).rejects.toThrow();
    expect(wallet.sent).toHaveLength(0);
  });

  it("does not disable the signer when the chain read fails with a network error", async () => {
    let attempts = 0;
    const {signing} = gate({
      getChainId: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("fetch failed");
        return 44005;
      },
    });

    await expect(signing.send({to: VAULT, data: "0xdeadbeef"})).rejects.toThrow(/fetch failed/);
    expect(signing.enabled()).toBe(true);
    // A retry once the RPC is back succeeds: an outage is not a mismatch.
    await expect(signing.send({to: VAULT, data: "0xdeadbeef"})).resolves.toBe(HASH);
  });
});

describe("the signer's other bounds", () => {
  it("only signs transactions addressed to the configured vault", async () => {
    const {wallet, signing} = gate();
    await expect(signing.send({to: MERCHANT, data: "0xdeadbeef"})).rejects.toThrow(
      /only signs transactions addressed to the Fiducia vault/,
    );
    expect(wallet.sent).toHaveLength(0);
  });

  it("refuses to attach native value, which the vault cannot accept", async () => {
    const {wallet, signing} = gate();
    await expect(signing.send({to: VAULT, data: "0xdeadbeef", value: 1n})).rejects.toThrow(
      /not payable/,
    );
    expect(wallet.sent).toHaveLength(0);
  });

  it("stays off, with a reason, when the key is not a 32-byte hex value", () => {
    const signing = createSigning({
      privateKey: "not-a-key",
      getChainId: async () => 44005,
      allowedTo: VAULT,
    });
    expect(signing.enabled()).toBe(false);
    expect(signing.status().detail).toMatch(/not a 32-byte hex private key/);
  });
});

describe("the key leaves the environment", () => {
  it("reads FIDUCIA_PRIVATE_KEY once and deletes it", () => {
    const key = generatePrivateKey();
    const env: NodeJS.ProcessEnv = {[PRIVATE_KEY_ENV]: key, PATH: "/usr/bin"};

    expect(takePrivateKeyFromEnv(env)).toBe(key);
    expect(PRIVATE_KEY_ENV in env).toBe(false);
    expect(takePrivateKeyFromEnv(env)).toBeUndefined();
    // Unrelated variables survive, so a child process still has a usable env.
    expect(env.PATH).toBe("/usr/bin");
  });

  it("treats a blank value as absent", () => {
    expect(takePrivateKeyFromEnv({[PRIVATE_KEY_ENV]: "   "})).toBeUndefined();
    expect(takePrivateKeyFromEnv({})).toBeUndefined();
  });
});

describe("the server echoes its own authority", () => {
  it("reports signing off in fiducia_stats with no key set", async () => {
    const statsResult =
      "0x" +
      [7n, 1n, 1n, 1n, 4_370_000n, 1_040_000n, 1_030_000n, 250_000n]
        .map((v) => v.toString(16).padStart(64, "0"))
        .join("");
    const client = await connectedServer({
      client: stubClient(async (req) => {
        if (req.method === "eth_call") return statsResult;
        if (req.method === "eth_chainId") return "0xabe5";
        throw new Error(`unexpected RPC call ${req.method}`);
      }),
    });

    const result = await call(client, "fiducia_stats");
    expect(result.isError).toBe(false);
    expect(payload(result).signing).toBe(SIGNING_OFF_DETAIL);
  });

  it("redacts the key from a tool error that quotes it", async () => {
    const key = generatePrivateKey();
    const address = privateKeyToAccount(key).address;
    const client = await connectedServer({
      client: failingClient(),
      signing: createSigning({
        privateKey: key,
        getChainId: async () => 44005,
        allowedTo: VAULT,
        // A signer that leaks: the kind of error message that is exactly how a
        // key ends up in a transcript. The bare, un-prefixed form, so the
        // scrubber is what removes it rather than the hex elision in
        // toPlainMessage.
        walletFactory: () => ({
          address,
          sendTransaction: async () => {
            throw new Error(`upstream rejected the request signed with ${key.slice(2)}`);
          },
        }),
      }),
    });

    const result = await call(client, "fiducia_sign_and_submit", {data: "0xdeadbeef"});
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain(key);
    expect(result.text).not.toContain(key.slice(2));
    expect(result.text).toContain(REDACTED);
  });
});

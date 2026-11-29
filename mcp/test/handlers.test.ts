import {describe, expect, it} from "vitest";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {createSigning} from "../src/signing.js";
import {
  AGENT,
  MERCHANT,
  PAYER,
  VAULT,
  call,
  connectedServer,
  failingClient,
  stubClient,
} from "./harness.js";

/**
 * The tool boundary must never throw.
 *
 * A calling agent distinguishes failure from success by `isError`. If a handler
 * throws, the client sees a protocol error or — worse — prose it has to parse,
 * so every tool is driven here against a transport that fails every request,
 * and every one of them has to come back as `isError: true` with a sentence.
 */

const EXPIRY = Math.floor(Date.now() / 1000) + 3600;

/** One set of valid arguments per tool. Every registered tool needs an entry. */
const FIXTURES: Record<string, Record<string, unknown>> = {
  fiducia_health: {},
  fiducia_hold: {id: 1},
  fiducia_holds: {merchant: MERCHANT},
  fiducia_mandate: {merchant: MERCHANT, agent: AGENT},
  fiducia_stats: {},
  fiducia_solvency: {},
  fiducia_quote_capture: {id: 1, amount: "100000"},
  fiducia_build_authorize: {merchant: MERCHANT, amount: "100000", expiry: EXPIRY, from: PAYER},
  fiducia_build_capture: {id: 1, amount: "100000", from: MERCHANT},
  fiducia_build_void: {id: 1, from: MERCHANT},
  fiducia_build_grant_mandate: {
    agent: AGENT,
    perCaptureCap: "100000",
    totalCap: "200000",
    expiry: EXPIRY,
    from: MERCHANT,
  },
  fiducia_build_revoke_mandate: {agent: AGENT, from: MERCHANT},
  fiducia_submit: {signedRawTx: "0x02f8aa"},
  fiducia_sign_and_submit: {data: "0xdeadbeef"},
};

/** Signing on, but every network call fails — so sign_and_submit fails on RPC. */
function brokenSigning() {
  const key = generatePrivateKey();
  return createSigning({
    privateKey: key,
    allowedTo: VAULT,
    getChainId: async () => {
      throw new Error("fetch failed");
    },
    walletFactory: () => ({
      address: privateKeyToAccount(key).address,
      sendTransaction: async () => {
        throw new Error("fetch failed");
      },
    }),
  });
}

describe("no handler throws out of the tool boundary", () => {
  it("registers exactly the tools the fixtures cover", async () => {
    const client = await connectedServer();
    const {tools} = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual(Object.keys(FIXTURES).sort());
  });

  it("marks every read and build tool readOnlyHint, and only the two senders not", async () => {
    const client = await connectedServer();
    const {tools} = await client.listTools();
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
    const mutating = tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
    expect(readOnly).toContain("fiducia_health");
    expect(readOnly).toContain("fiducia_quote_capture");
    expect(readOnly).toContain("fiducia_build_capture");
    expect(mutating.sort()).toEqual(["fiducia_sign_and_submit", "fiducia_submit"]);
  });

  it.each(Object.keys(FIXTURES))("%s returns isError when the RPC is down", async (name) => {
    const client = await connectedServer({
      client: failingClient(),
      signing: brokenSigning(),
    });

    const result = await call(client, name, FIXTURES[name]);

    expect(result.isError, `${name} should report isError`).toBe(true);
    expect(result.text.length).toBeGreaterThan(0);
    // A sentence, not a stack trace and not a hex blob.
    expect(result.text).not.toMatch(/\n\s+at /);
    expect(result.text).not.toMatch(/0x[0-9a-fA-F]{48,}/);
  });

  it("explains an RPC outage in plain language rather than quoting the transport", async () => {
    const client = await connectedServer({client: failingClient()});
    const result = await call(client, "fiducia_health");
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Couldn't reach the Aevum network/);
  });

  it("refuses a capture quote for an id that was never opened, with a usable hint", async () => {
    // getHold on an unopened id returns a zeroed struct, so there is no
    // merchant to default the quote's caller to.
    const zeroHold = `0x${"0".repeat(64 * 6)}`;
    const client = await connectedServer({
      client: stubClient(async (req) => {
        if (req.method === "eth_call") return zeroHold;
        throw new Error(`unexpected RPC call ${req.method}`);
      }),
    });

    const result = await call(client, "fiducia_quote_capture", {id: 4242, amount: "100000"});
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/never been opened/);
    expect(result.text).toMatch(/fiducia_holds/);
  });

  it("refuses to sign when signing is off, without touching the network", async () => {
    const client = await connectedServer({client: failingClient()});
    const result = await call(client, "fiducia_sign_and_submit", {data: "0xdeadbeef"});
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Autonomous signing is off \(default\)/);
    expect(result.text).toMatch(/FIDUCIA_PRIVATE_KEY/);
  });

  it("asks for `from` rather than guessing one when signing is off", async () => {
    const client = await connectedServer({client: failingClient()});
    const result = await call(client, "fiducia_build_capture", {id: 1, amount: "100000"});
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/`from` is required/);
  });
});

describe("the tool boundary reports input mistakes as isError too", () => {
  it("rejects a float amount with the rule and an example", async () => {
    const client = await connectedServer();
    const result = await call(client, "fiducia_quote_capture", {id: 1, amount: "1.5"});
    expect(result.isError).toBe(true);
    expect(result.text).toContain('1 tUSD8 is "1000000"');
    expect(result.text).toContain("no decimal point");
  });

  it("rejects a bare number amount with the same rule", async () => {
    const client = await connectedServer();
    const result = await call(client, "fiducia_build_capture", {
      id: 1,
      amount: 100000,
      from: MERCHANT,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("integer strings in tUSD8 base units");
  });

  it("rejects mandate caps the vault would reject, before any RPC call", async () => {
    const client = await connectedServer({client: failingClient()});
    const result = await call(client, "fiducia_build_grant_mandate", {
      agent: AGENT,
      perCaptureCap: "600000",
      totalCap: "500000",
      expiry: EXPIRY,
      from: MERCHANT,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/InvalidMandateCaps/);
  });

  it("rejects an expiry past the vault's 30-day maximum, before any RPC call", async () => {
    const client = await connectedServer({client: failingClient()});
    const result = await call(client, "fiducia_build_authorize", {
      merchant: MERCHANT,
      amount: "100000",
      expiry: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 40,
      from: PAYER,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/at most 30 days/);
  });

  it("rejects a hold where the payer is also the merchant", async () => {
    const client = await connectedServer({client: failingClient()});
    const result = await call(client, "fiducia_build_authorize", {
      merchant: MERCHANT,
      amount: "100000",
      expiry: EXPIRY,
      from: MERCHANT,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/MerchantIsPayer/);
  });
});
